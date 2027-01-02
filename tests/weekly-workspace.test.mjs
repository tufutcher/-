import test from "node:test";
import assert from "node:assert/strict";
import {annualWeek,annualDay} from "../modules/annual_recap_data.js";
import {dateRange,blankItem,rangeCells,setActivity,hasActivity,normalizeItem,parseGridPaste,savePayload,readDraft,writeDraft,clearDraft,commitWeeklyWorkspace} from "../api/weekly_workspace.js";
import {summarizeXp} from "../modules/weekly_xp.js";
const days=dateRange("2026-12-28","2027-01-03");
const member={id:"member1",display_name:"屠夫"};
test("range crosses year and bounds invalid intervals",()=>{assert.equal(days.length,7);assert.equal(days[6],"2027-01-03");assert.equal(dateRange("2027-01-03","2026-12-28").length,0);assert.equal(dateRange("2025-01-01","2027-01-03").length,0)});
test("horizontal and vertical Shift range, reverse and unrelated cells",()=>{
  const a={key:"a",date:days[0],kind:"draw"},b={key:"a",date:days[6],kind:"draw"};
  assert.equal(rangeCells(a,b,["a","b","c"],days).length,7);
  assert.equal(rangeCells(b,a,["a","b","c"],days).length,7);
  assert.equal(rangeCells(a,{key:"c",date:days[0],kind:"draw"},["a","b","c"],days).length,3);
  assert.equal(rangeCells(a,{key:"c",date:days[6],kind:"draw"},["a","b","c"],days).length,1);
  assert.equal(rangeCells(a,{...b,kind:"reflect"},["a","b","c"],days).length,1);
});
test("activities independent; legacy reflections merge and can be removed",()=>{
  const row={...blankItem(member),deep_reflection_dates:[days[0]]};
  setActivity(row,days[0],"draw",true);setActivity(row,days[0],"challenge",true);row.challenge_xp_overrides[days[0]]=17;
  setActivity(row,days[0],"reflect",false);
  assert.equal(hasActivity(row,days[0],"reflect"),false);
  assert.equal(hasActivity(row,days[0],"draw"),true);
  assert.equal(normalizeItem(row).challenge_xp_overrides[days[0]],17);
  setActivity(row,days[0],"challenge",false);assert.deepEqual(row.challenge_xp_overrides,{});
});
test("paste requires dates and exact existing names, supports blank and explicit clear",()=>{
  const row=blankItem(member);
  const ops=parseGridPaste("成员\t"+days[0]+"\t"+days[1]+"\t"+days[2]+"\n屠夫\tD+R+C:17\t\t-",[row],days);
  assert.equal(ops.length,2);assert.equal(ops[0].xp,17);assert.equal(ops[1].draw,false);
  assert.throws(()=>parseGridPaste("成员\t"+days[0]+"\n屠夫\tC:1001",[row],days));
  assert.throws(()=>parseGridPaste("成员\t"+days[0]+"\n未知\tD",[row],days));
});
test("save includes explicit removals only, excludes empty new roster placeholders and preserves metadata",()=>{
  const row={...blankItem(member),id:"existing",cover_image_url:"https://example.com/test.png",summary:"旧总结"};
  const payload=savePayload({id:"report",title:"测试",weekly_report_items:[row,blankItem({id:"empty",display_name:"未录入"})]},"v1");
  assert.equal(payload.p_items.length,1);assert.deepEqual(payload.p_remove_ids,[]);
  assert.equal(payload.p_items[0].summary,"旧总结");assert.equal(payload.p_items[0].cover_image_url,row.cover_image_url);
});
test("draft namespace and pending request survive reopening; conflict is reported",async()=>{
  const cache=new Map(),storage={getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)};
  const payload={p_report_id:"report",p_request_id:"same-request"};
  assert.equal(writeDraft("a","report",{report:{id:"report"},version:"v1",pending:payload},storage),true);
  assert.deepEqual(readDraft("a","report",storage).pending,payload);
  assert.equal(readDraft("b","report",storage),null);
  await assert.rejects(commitWeeklyWorkspace({rpc:async()=>({error:{code:"40001",message:"WEEKLY_CONFLICT"}})},payload),e=>e.conflict);
  clearDraft("a","report",storage);assert.equal(readDraft("a","report",storage),null);
});
test("existing weekly/month XP dedup unchanged",()=>{
  const row=blankItem(member);setActivity(row,days[0],"draw",true);setActivity(row,days[0],"reflect",true);setActivity(row,days[0],"challenge",true);
  const reports=[{weekly_report_items:[row]},{weekly_report_items:[row]}];
  assert.equal(summarizeXp(reports,days[0],days[6])[0].xp,25);
  assert.equal(annualWeek(annualDay("2027-01-03T10:00:00Z")),days[0]);
});
