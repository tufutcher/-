import {
  loadWeeklyReports,
  createWeeklyReport
} from "../api/weekly_report.js";

import { openWeeklyEditor } from "./weekly_editor.js";
import { openWeeklyXpOverview } from "./weekly_xp.js";

let weeklyReportsCache = [];

export async function openWeeklyReportManager(){
  const old = document.getElementById("weekly-report-manager");

  if(old){
    old.remove();
  }

  const modal = document.createElement("div");
  modal.id = "weekly-report-manager";
  modal.className = "modal-bg detail-viewer-bg";

  modal.innerHTML = `
<div class="weekly-manager-card">

  <div class="weekly-manager-head">
    <div>
      <h2>历史海报档案</h2>
      <p>保留旧周报的代表图、总结与排版，可继续制作海报；这里不再参与活动统计。</p>
    </div>

    <button id="weekly-close" type="button">
      关闭
    </button>
  </div>

  <div class="weekly-list-head">
    <h3>已有报告</h3>

    <div class="weekly-list-actions">
      <button id="weekly-xp-week-show" type="button">周度经验值</button>
      <button id="weekly-xp-show" type="button">月度经验值</button>
      <button id="weekly-annual-recap" type="button">年度回顾</button>
      <button id="weekly-create" type="button">
        制作海报
      </button>

      <button id="weekly-refresh" type="button">
        刷新
      </button>
    </div>
  </div>

  <div id="weekly-report-list"></div>

</div>
`;

  document.body.appendChild(modal);
  bindWeeklyBaseEvents(modal);
  await renderWeeklyReportList();
}

function bindWeeklyBaseEvents(modal){
  const close = modal.querySelector("#weekly-close");
  const refresh = modal.querySelector("#weekly-refresh");
  const create = modal.querySelector("#weekly-create");
  modal.querySelector("#weekly-xp-week-show")?.addEventListener("click",() => openWeeklyXpOverview("week"));
  modal.querySelector("#weekly-xp-show")?.addEventListener("click",() => openWeeklyXpOverview("month"));
  modal.querySelector("#weekly-annual-recap")?.addEventListener("click",async()=>{
    try{const m=await import("./annual_recap.js");await m.openAnnualRecapManager();}
    catch(e){window.showToast?.("年度回顾打开失败："+e.message,"错误","error");}
  });

  if(close){
    close.onclick = () => modal.remove();
  }

  modal.onclick = e => {
    if(e.target === modal){
      modal.remove();
    }
  };

  if(refresh){
    refresh.onclick = async () => {
      await renderWeeklyReportList();
    };
  }

  if(create){
    create.onclick = async () => {
      await handleCreateWeeklyReport();
    };
  }
}

async function renderWeeklyReportList(){
  const list = document.getElementById("weekly-report-list");

  if(!list){
    return;
  }

  weeklyReportsCache = await loadWeeklyReports(window.__sb);

  if(!weeklyReportsCache.length){
    list.innerHTML = `
<div class="weekly-empty">
  还没有报告。
</div>
`;
    return;
  }

  list.innerHTML = weeklyReportsCache.map(report => {
    const count = report.weekly_report_items?.length || 0;

    return `
<div class="weekly-report-row">

  <div>
    <strong>${escapeHtml(report.title)}</strong>
    <p>${report.start_date} - ${report.end_date} · ${count} 人</p>
  </div>

  <div class="weekly-row-actions">
    <button
      data-weekly-open="${report.id}"
      type="button"
    >
      编辑
    </button>


  </div>

</div>
`;
  }).join("");

  bindWeeklyListEvents();
}

function bindWeeklyListEvents(){
  document
    .querySelectorAll("[data-weekly-open]")
    .forEach(btn => {
      btn.onclick = () => {
        const report = weeklyReportsCache.find(
          item => item.id === btn.dataset.weeklyOpen
        );

        if(report){
          openWeeklyEditor(report);
        }
      };
    });


}

async function handleCreateWeeklyReport(){
  const startDate = formatDate(new Date());
  const endDate = addDays(startDate, 6);

  const result = await createWeeklyReport(
    window.__sb,
    {
      title: "本周创作报告",
      start_date: startDate,
      end_date: endDate,
      theme_color: "#ff6a16",
      event_notes: "",
      poster_columns: 9,
      poster_name_font: 28,
      poster_card_font: 16,
      poster_event_font: 10,
      challenge_xp: 5,
      hide_member_text: true
    }
  );

  if(result.error || !result.data){
    window.showToast?.(
      "创建失败：请先在 Supabase 执行 supabase-challenge-xp-migration.sql",
      "错误",
      "error"
    );
    return;
  }

  const report = {
    ...result.data,
    weekly_report_items: []
  };

  weeklyReportsCache.unshift(report);

  window.showToast?.(
    "报告创建成功",
    "完成",
    "success"
  );

  await renderWeeklyReportList();
  openWeeklyEditor(report);
}

function addDays(dateString, amount){
  const date = new Date(dateString);
  date.setDate(date.getDate() + amount);
  return formatDate(date);
}

function formatDate(date){
  return date.getFullYear() +
    "-" +
    String(date.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(date.getDate()).padStart(2, "0");
}

function escapeHtml(value){
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
