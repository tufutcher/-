import test from "node:test";
import assert from "node:assert/strict";
import {dailyRowsAsReports,dailyReport,buildDailyChanges,readDailyDraft,writeDailyDraft,listDailyDrafts,listOldWeeklyDrafts,commitDailyWorkspace} from "../api/daily_activity.js";
import {setActivity,writeDraft,hasActivity} from "../api/weekly_workspace.js";
import {summarizeXp} from "../modules/weekly_xp.js";
import {memberInitial,sortMembers,allowsIndexKey} from "../modules/member_index.js";
import {currentRange,shiftedRange} from "../modules/weekly_workspace.js";
const start="2026-12-28",end="2027-01-03";
const members=[{id:"a",display_name:"屠夫"},{id:"b",display_name:"阿茉"}];
const make=(day,draw,reflect,challenge_xp)=>({activity_key:"member:a",member_id:"a",display_name:"屠夫",day,draw,reflect,challenge_xp});
const rows=[make(start,true,true,0),make(end,true,false,17),{activity_key:"legacy:旧成员",member_id:null,display_name:"旧成员",day:start,draw:true,reflect:false,challenge_xp:null}];
const snapshot={rows,members,start_date:start,end_date:end,version:"v0"};
test("canonical reader preserves old totals, legacy member and 0 XP challenge",()=>{
  const reports=dailyRowsAsReports(rows);
  assert.equal(reports[0].weekly_report_items.length,2);
  const r=summarizeXp(reports,start,end);
  assert.equal(r.find(x=>x.xp===47).xp,47);
  assert.equal(r.find(x=>x.xp===10).xp,10);
  assert.equal(reports[0].weekly_report_items[0].challenge_dates.length,2);
});
test("auto roster includes untouched members; only modified dates are sent",()=>{
  const r=dailyReport(snapshot);
  assert.equal(r.weekly_report_items.length,2);
  assert.equal(hasActivity(r.weekly_report_items[1],start,"draw"),false);
  assert.deepEqual(buildDailyChanges(r,rows),[]);
  setActivity(r.weekly_report_items[0],start,"draw",false);
  setActivity(r.weekly_report_items[1],end,"challenge",true);
  assert.deepEqual(buildDailyChanges(r,rows),[
    {member_id:"a",day:start,draw:false,reflect:true,challenge_xp:0},
    {member_id:"b",day:end,draw:false,reflect:false,challenge_xp:5}
  ]);
});
test("clearing all activities sends explicit tombstone",()=>{
  const r=dailyReport(snapshot);
  for(const k of ["draw","reflect","challenge"])setActivity(r.weekly_report_items[0],start,k,false);
  assert.deepEqual(buildDailyChanges(r,rows),[{member_id:"a",day:start,draw:false,reflect:false,challenge_xp:null}]);
});
test("range navigation crosses year and leap day",()=>{
  assert.deepEqual(currentRange("week","2027-01-03"),[start,end]);
  assert.deepEqual(shiftedRange(start,end,"week",1),["2027-01-04","2027-01-10"]);
  assert.deepEqual(currentRange("month","2028-02-17"),["2028-02-01","2028-02-29"]);
  assert.deepEqual(shiftedRange("2026-12-01","2026-12-31","month",1),["2027-01-01","2027-01-31"]);
});
test("indexing Latin and pinyin; keyboard ignores text entry and composition",()=>{
  for(const [name,initial] of [["安夏","A"],["屠夫","T"],["茉愁","M"],["小砍","X"],["过氧化氢","G"],["江月","J"],["叶七","Y"],["寂蓼","J"],["凌左一","L"],["Apple","A"],["123","\x23"],["菌茉","J"]])assert.equal(memberInitial(name),initial,name);
  assert.equal(sortMembers(members)[0].id,"b");
  assert.equal(allowsIndexKey({key:"a"}),true);
  assert.equal(allowsIndexKey({key:"a",isComposing:true}),false);
  assert.equal(allowsIndexKey({key:"a",target:{closest:()=>true}}),false);
  assert.equal(allowsIndexKey({key:"a",ctrlKey:true}),false);
});
test("range drafts coexist with legacy drafts; retries keep exact payload",async()=>{
  const cache=new Map(),storage={get length(){return cache.size},key:i=>[...cache.keys()][i],getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)};
  const data={report:dailyReport(snapshot),version:"v0",baseRows:rows,pending:{p_request_id:"same"}};
  assert.equal(writeDailyDraft("user",start,end,data,storage),true);
  writeDraft("user","old",{report:{id:"old"},version:"v0"},storage);
  assert.equal(listDailyDrafts("user",storage).length,1);
  assert.equal(listOldWeeklyDrafts("user",storage).length,1);
  assert.equal(readDailyDraft("user",start,end,storage).pending.p_request_id,"same");
  assert.equal(readDailyDraft("user",start,start,storage),null);
  await assert.rejects(commitDailyWorkspace({rpc:async()=>({error:{code:"40001",message:"WEEKLY_CONFLICT"}})},{}),e=>e.conflict);
});
