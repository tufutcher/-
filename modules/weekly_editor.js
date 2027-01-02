import {
  uploadWeeklyCover,
  findOrCreateMember
} from "../api/weekly_report.js";

import {
  renderWeeklyPoster,
  setPosterNameFontSize,
  setPosterCardFontSize,
  setPosterEventFontSize
} from "./weekly_poster.js";
import { DEFAULT_CHALLENGE_XP, getChallengeXpForDate, normalizeChallengeXp, getReflectionDates } from "./xp_rules.js";
import { isDrawclubOwner, requireOwnerPassword } from "../api/admin_security.js";
import { clone, loadWeeklyWorkspace, workspaceReport, savePayload, commitWeeklyWorkspace, readDraft, writeDraft, clearDraft, downloadDraft, hasData, setActivity, hasActivity } from "../api/weekly_workspace.js";

let editorColumns = 9;
let editorNameFont = 28;
let editorCardFont = 16;
let editorEventFont = 10;
let editorPanel = "members";

export async function openWeeklyEditor(report){
  if(document.getElementById("weekly-editor"))return;
  let snapshot;
  try{snapshot=await loadWeeklyWorkspace(window.__sb,report.id)}
  catch(e){window.showToast?.(e.message,"无法打开编辑器","error");return}
  if(document.getElementById("weekly-editor"))return;
  const userId=window.state?.user?.id;
  if(!userId)return;
  const draft=readDraft(userId,report.id);
  report=draft?clone(draft.report):workspaceReport(snapshot);
  report.weekly_report_items=(report.weekly_report_items||[]).filter(hasData);
  ensureWeeklyEditorPatchCss();

  report.title = report.title || "本周创作报告";
  report.start_date = report.start_date || formatDate(new Date());
  report.end_date = report.end_date || addDays(report.start_date, 6);
  report.theme_color = normalizeColor(report.theme_color);

  editorColumns = Number(report.poster_columns) || 9;
  editorNameFont = Number(report.poster_name_font) || 28;
  editorCardFont = Number(report.poster_card_font) || 16;
  editorEventFont = Number(report.poster_event_font) || 10;
  report.hide_member_text = report.hide_member_text !== false;

  Object.assign(report, {
    poster_columns: editorColumns,
    poster_name_font: editorNameFont,
    poster_card_font: editorCardFont,
    poster_event_font: editorEventFont
  });

  setPosterNameFontSize(editorNameFont);
  setPosterCardFontSize(editorCardFont);
  setPosterEventFontSize(editorEventFont);

  const modal = document.createElement("div");
  modal.id = "weekly-editor";
  modal.className = "modal-bg";
  const session={userId,version:draft?.version||snapshot.version,removeIds:draft?.removeIds||[],
    pending:draft?.pending||null,conflict:Boolean(draft&&draft.version!==snapshot.version&&!draft.pending),busy:false,baseline:"",report,anchor:null};
  modal.weeklySession=session;

  const escHandler = e => {
    if(e.key === "Escape") closeEditor(modal, escHandler);
  };

  modal.onclick = e => {
    if(e.target === modal) closeEditor(modal, escHandler);
  };

  document.addEventListener("keydown", escHandler);

  modal.innerHTML = `
<div class="weekly-editor-layout">
  <aside class="weekly-editor-sidebar">
    <div class="weekly-editor-sidebar-head">
      <h2>历史海报编辑</h2>
      <p>此处仅编辑海报档案，不会影响每日活动、积分或排行榜。</p>
    </div>

    <div class="weekly-editor-panel-switch">
      <button class="editor-panel-toggle ${editorPanel === "members" ? "is-active" : ""}" data-editor-panel="members" type="button">成员</button>
      <button class="editor-panel-toggle ${editorPanel === "events" ? "is-active" : ""}" data-editor-panel="events" type="button">事件</button>
    </div>

    <div class="weekly-editor-side-panel ${editorPanel === "members" ? "is-active" : ""}" data-panel-name="members">
      <div id="editor-member-list"></div>
      <button id="editor-add-member" class="editor-add-member" type="button">＋ 添加成员</button>
    </div>

    <div class="weekly-editor-side-panel ${editorPanel === "events" ? "is-active" : ""}" data-panel-name="events">
      <div class="weekly-event-editor">
        <div class="weekly-event-editor-head">
          <strong>本期事件</strong>
          <span>空日期不会显示。</span>
        </div>
        <div id="editor-event-list"></div>
      </div>
    </div>
  </aside>

  <main class="weekly-editor-main">
    <div class="weekly-editor-settings-panel">
      <div class="weekly-settings-fields">
        <label><span>开始</span><input id="editor-start" type="date" value="${escapeHtml(report.start_date)}"></label>
        <label><span>结束</span><input id="editor-end" type="date" value="${escapeHtml(report.end_date)}"></label>
        <label class="weekly-color-field"><span>主题色</span><input id="editor-theme-color" type="color" value="${escapeHtml(report.theme_color)}"></label>
        <label><span>每行</span><select id="editor-columns">${renderColumnOptions(editorColumns)}</select></label>
        <label><span>名字</span><input type="range" id="editor-name-font" min="16" max="48" value="${editorNameFont}"><em id="editor-name-font-value">${editorNameFont}</em></label>
        <label><span>正文</span><input type="range" id="editor-card-font" min="10" max="20" value="${editorCardFont}"><em id="editor-card-font-value">${editorCardFont}</em></label>
        <label><span>事件字</span><input type="range" id="editor-event-font" min="1" max="20" value="${editorEventFont}"><em id="editor-event-font-value">${editorEventFont}</em></label>
      </div>
      <div class="weekly-settings-actions">
        <label class="weekly-hide-member-text"><input id="editor-hide-member-text" type="checkbox" ${report.hide_member_text ? "checked" : ""}>隐藏评价和称号</label>
        <span id="editor-draft-status" role="status"></span>
        <button id="editor-draft-export" type="button">导出草稿</button>
        <button id="editor-draft-reload" type="button">刷新 / 放弃草稿</button>
        <button id="editor-close-safe" type="button">关闭</button>
        <button id="editor-save" class="editor-save" type="button">保存报告</button>
        <button id="editor-export" class="editor-export" type="button">导出图片</button>
      </div>
    </div>

    <div class="weekly-editor-preview">
      <div id="editor-poster"></div>
    </div>
  </main>
</div>`;

  document.body.appendChild(modal);
  renderEditorEvents(report, modal);
  renderEditorMembers(report);
  renderEditorPoster(report);
  bindEditorEvents(report, modal);
  session.baseline=JSON.stringify(report);
  modal.querySelector("#editor-close-safe").onclick=()=>closeEditor(modal,escHandler);
  modal.querySelector("#editor-draft-export").onclick=()=>downloadDraft({report,version:session.version,removeIds:session.removeIds,pending:session.pending});
  modal.querySelector("#editor-draft-reload").onclick=async()=>{
    if(session.busy||!await (window.showConfirm?.({title:"刷新云端数据？",message:"本机草稿将被丢弃，请先导出备份。",confirmText:"刷新",cancelText:"取消"})??Promise.resolve(confirm("丢弃草稿？"))))return;
    clearDraft(userId,report.id);modal.remove();document.removeEventListener("keydown",escHandler);openWeeklyEditor(report);
  };
  for(const event of ["input","change","click"])modal.addEventListener(event,()=>queueMicrotask(()=>persistLegacy(modal)));
  updateLegacyControls(modal);
  setText("editor-draft-status",session.conflict?"云端版本已变化，请先导出草稿再刷新":session.pending?"上次提交待确认，请重试":draft?"已恢复本机草稿":"云端数据已加载");
  const hideMemberText = modal.querySelector("#editor-hide-member-text");
  if(hideMemberText){
    hideMemberText.onchange = () => {
      report.hide_member_text = hideMemberText.checked;
      renderEditorPoster(report);
    };
  }

}

function ensureWeeklyEditorPatchCss(){
  if(document.getElementById("weekly-editor-patch-css")) return;
  const link = document.createElement("link");
  link.id = "weekly-editor-patch-css";
  link.rel = "stylesheet";
  link.href = "styles/weekly_editor_patch.css";
  document.head.appendChild(link);
}

function persistLegacy(modal,force=false){
  const session=modal?.weeklySession;
  if(!session)return true;
  const report=session.report,serialized=JSON.stringify(report);
  if(!force&&(session.busy||serialized===session.baseline))return true;
  const ok=writeDraft(session.userId,report.id,{report,version:session.version,removeIds:session.removeIds,pending:session.pending});
  if(ok)session.baseline=serialized;
  setText("editor-draft-status",ok?"本机草稿已保存":"本机草稿写入失败，请导出备份");
  return ok;
}
function updateLegacyControls(modal){
  const session=modal.weeklySession;
  const locked=session.busy||session.pending||session.conflict;
  const safe=new Set(["editor-save","editor-draft-export","editor-draft-reload","editor-close-safe"]);
  for(const el of modal.querySelectorAll("button,input,select,textarea")){
    if(safe.has(el.id))continue;
    if(locked){if(!el.disabled){el.disabled=true;el.dataset.workspaceLocked="1"}}
    else if(el.dataset.workspaceLocked){el.disabled=false;delete el.dataset.workspaceLocked}
  }
  const save=modal.querySelector("#editor-save");
  save.disabled=session.busy||session.conflict;save.textContent=session.busy?"保存中…":session.pending?"重试提交":"保存报告";
}
function closeEditor(modal, escHandler){
  if(modal.weeklySession?.busy)return;
  if(!persistLegacy(modal)&&!confirm("本机草稿无法保存，确定关闭？建议先导出草稿。"))return;
  modal.remove();
  document.removeEventListener("keydown", escHandler);
}

function bindEditorEvents(report, modal){
  bindPanelTabs(modal);
  bindMeta(report, modal);

  bindControl(modal, "#editor-columns", "change", value => {
    editorColumns = Number(value) || 9;
    report.poster_columns = editorColumns;
    renderEditorPoster(report);
  });

  bindControl(modal, "#editor-name-font", "input", value => {
    editorNameFont = Number(value) || 28;
    report.poster_name_font = editorNameFont;
    setPosterNameFontSize(editorNameFont);
    setText("editor-name-font-value", editorNameFont);
    renderEditorPoster(report);
  });

  bindControl(modal, "#editor-card-font", "input", value => {
    editorCardFont = Number(value) || 16;
    report.poster_card_font = editorCardFont;
    setPosterCardFontSize(editorCardFont);
    setText("editor-card-font-value", editorCardFont);
    renderEditorPoster(report);
  });

  bindControl(modal, "#editor-event-font", "input", value => {
    editorEventFont = Number(value) || 10;
    report.poster_event_font = editorEventFont;
    setPosterEventFontSize(editorEventFont);
    setText("editor-event-font-value", editorEventFont);
    renderEditorPoster(report);
  });

  modal.querySelector("#editor-export")?.addEventListener("click", async e => {
    report.event_notes = collectEditorEvents(report, modal);
    renderEditorPoster(report);
    await exportEditorPoster(report, e.currentTarget);
  });

  modal.querySelector("#editor-save")?.addEventListener("click", async e => {
    await saveEditorReport(report, modal, e.currentTarget);
  });

  modal.querySelector("#editor-add-member")?.addEventListener("click", async () => {
    const name = prompt("请输入成员名字");
    if(!name?.trim()) return;

    const session=modal.weeklySession;
    if(!session||session.busy||session.pending||session.conflict)return;
    session.busy=true;updateLegacyControls(modal);
    let member;
    try{member=await findOrCreateMember(window.__sb, name.trim())}
    catch(e){window.showToast?.(e.message,"成员创建失败","error")}
    finally{session.busy=false;updateLegacyControls(modal)}
    if(!member){
      window.showToast?.("成员创建失败", "错误", "error");
      return;
    }

    report.weekly_report_items = report.weekly_report_items || [];
    if(report.weekly_report_items.some(item => item.member_id === member.id)){
      window.showToast?.("成员已经在本期周报中", "提示");
      return;
    }
    report.weekly_report_items.push({
      member_id: member.id,
      include_empty: true,
      display_name: member.display_name,
      checkin_dates: [],
      reflection_dates: [],
      challenge_dates: [],
      challenge_xp_overrides: {},
      cover_image_url: "",
      cover_storage_path: "",
      summary: "",
      nickname_title: "",
      sort_order: report.weekly_report_items.length
    });

    sortItems(report);
    renderEditorMembers(report);
    renderEditorPoster(report);
    persistLegacy(modal);
  });
}

function bindPanelTabs(modal){
  modal.querySelectorAll("[data-editor-panel]").forEach(btn => {
    btn.onclick = () => {
      editorPanel = btn.dataset.editorPanel || "members";
      modal.querySelectorAll("[data-editor-panel]").forEach(item => {
        item.classList.toggle("is-active", item.dataset.editorPanel === editorPanel);
      });
      modal.querySelectorAll("[data-panel-name]").forEach(panel => {
        panel.classList.toggle("is-active", panel.dataset.panelName === editorPanel);
      });
    };
  });
}

function bindControl(modal, selector, eventName, apply){
  const el = modal.querySelector(selector);
  if(!el) return;
  el.addEventListener(eventName, () => apply(el.value));
}

function bindMeta(report, modal){
  const start = modal.querySelector("#editor-start");
  const end = modal.querySelector("#editor-end");
  const color = modal.querySelector("#editor-theme-color");
  const events = modal.querySelector("#editor-event-list");

  if(start) start.onchange = () => updateDateRange(report, modal, start, end);
  if(end) end.onchange = () => updateDateRange(report, modal, start, end);

  if(color){
    color.oninput = () => {
      report.theme_color = normalizeColor(color.value);
      renderEditorPoster(report);
    };
  }

  if(events){
    events.oninput = e => {
      if(e.target.matches("[data-event-date]")){
        report.event_notes = collectEditorEvents(report, modal);
        renderEditorPoster(report);
      }
    };
  }
}

function updateDateRange(report, modal, startInput, endInput){
  report.event_notes = collectEditorEvents(report, modal);
  report.start_date = startInput?.value || report.start_date;
  report.end_date = endInput?.value || report.end_date;

  if(report.start_date && report.end_date && report.start_date > report.end_date){
    report.end_date = report.start_date;
    if(endInput) endInput.value = report.end_date;
  }

  renderEditorEvents(report, modal);
  renderEditorMembers(report);
  renderEditorPoster(report);
}

async function saveEditorReport(report, modal, save){
  const session=modal.weeklySession;
  if(session.busy||session.conflict)return;
  if(!session.pending){
    report.event_notes=collectEditorEvents(report,modal);
    report.theme_color=normalizeColor(report.theme_color);
    if(!report.start_date||!report.end_date){window.showToast?.("请选择日期","保存失败","error");return}
    sortItems(report);report.weekly_report_items.forEach((item,i)=>{item.sort_order=i});
    session.pending=savePayload(report,session.version,session.removeIds);
  }
  session.busy=true;updateLegacyControls(modal);
  if(session.removeIds.length&&!await requireOwnerPassword(window.__sb,"从周报中删除成员记录")){
    session.busy=false;session.pending=null;persistLegacy(modal,true);updateLegacyControls(modal);return;
  }
  if(!persistLegacy(modal,true)){session.pending=null;session.busy=false;updateLegacyControls(modal);window.showToast?.("无法保存本机草稿，请先导出","未提交","error");return}
  session.busy=true;updateLegacyControls(modal);
  try{
    const result=await commitWeeklyWorkspace(window.__sb,session.pending);
    Object.assign(report,workspaceReport(result));
    session.version=result.version;session.pending=null;session.removeIds=[];session.conflict=false;
    clearDraft(session.userId,report.id);
    renderEditorEvents(report,modal);renderEditorMembers(report);renderEditorPoster(report);
    session.baseline=JSON.stringify(report);
    setText("editor-draft-status","海报档案保存成功 · 不影响统计");
    window.showToast?.("报告保存成功","完成","success");
  }catch(e){
    if(e.conflict){session.pending=null;session.conflict=true}else if(e.definite){session.pending=null}
    persistLegacy(modal,true);setText("editor-draft-status",e.message);
    window.showToast?.(e.message,"保存未确认，草稿保留","error");
  }finally{session.busy=false;updateLegacyControls(modal)}
}

async function exportEditorPoster(report, exportBtn){
  if(typeof html2canvas === "undefined"){
    window.showToast?.("缺少图片导出组件", "失败", "error");
    return;
  }

  exportBtn.disabled = true;
  exportBtn.textContent = "生成中...";

  const stage = document.createElement("div");
  stage.className = "weekly-export-stage";
  stage.style.position = "fixed";
  stage.style.left = "-100000px";
  stage.style.top = "0";
  stage.style.width = "max-content";
  stage.style.height = "max-content";
  stage.style.opacity = "1";
  stage.style.pointerEvents = "none";
  document.body.appendChild(stage);

  try{
    const exportReport = await buildExportReport(report);
    renderWeeklyPoster(exportReport, stage, { columns: exportReport.poster_columns || editorColumns });

    const poster = stage.querySelector(".weekly-poster-canvas");
    if(!poster) throw new Error("poster not found");

    poster.classList.add("is-exporting");
    await waitForPosterImages(poster);
    await nextFrame();

    const canvas = await html2canvas(poster, {
      scale: 2,
      backgroundColor: exportReport.theme_color || "#ff6a16",
      useCORS: true,
      allowTaint: false,
      imageTimeout: 30000,
      logging: false
    });

    const link = document.createElement("a");
    link.download = "creative-report.png";
    link.href = canvas.toDataURL("image/png");
    link.click();
    window.showToast?.("报告图片已生成", "完成", "success");
  }catch(err){
    console.error("export weekly poster error:", err);
    window.showToast?.("图片生成失败", "错误", "error");
  }finally{
    stage.remove();
    exportBtn.disabled = false;
    exportBtn.textContent = "导出图片";
  }
}

async function buildExportReport(report){
  const items = await Promise.all(
    (report.weekly_report_items || []).map(async item => {
      const imageUrl = await imageUrlToDataUrl(item.cover_image_url || "");
      return {
        ...item,
        cover_image_url: imageUrl || item.cover_image_url || ""
      };
    })
  );

  return {
    ...report,
    weekly_report_items: items
  };
}

async function imageUrlToDataUrl(url){
  if(!url || url.startsWith("data:")) return url || "";

  try{
    const response = await fetch(url, { mode: "cors", cache: "force-cache" });
    if(!response.ok) return url;

    const blob = await response.blob();
    return await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result || url);
      reader.onerror = () => resolve(url);
      reader.readAsDataURL(blob);
    });
  }catch(err){
    console.warn("weekly export image fallback:", err);
    return url;
  }
}

function waitForPosterImages(root){
  const images = Array.from(root.querySelectorAll("img"));
  return Promise.all(images.map(img => {
    if(img.complete && img.naturalWidth > 0) return Promise.resolve();
    return new Promise(resolve => {
      img.onload = resolve;
      img.onerror = resolve;
    });
  }));
}

function nextFrame(){
  return new Promise(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function renderEditorEvents(report, modal){
  const box = modal.querySelector("#editor-event-list");
  if(!box) return;

  const dates = getDateRange(report.start_date, report.end_date);
  if(!dates.length){
    box.innerHTML = `<div class="weekly-empty">请先选择日期。</div>`;
    return;
  }

  const eventMap = parseEventNotes(report.event_notes, report);
  box.innerHTML = dates.map(date => `
<label class="editor-event-item">
  <span>${formatChineseDate(date)}</span>
  <textarea data-event-date="${date}" placeholder="这一天发生了什么">${escapeHtml(eventMap[date] || "")}</textarea>
</label>`).join("");
}

function collectEditorEvents(report, modal){
  const dates = getDateRange(report.start_date, report.end_date);
  const inputs = Array.from(modal.querySelectorAll("[data-event-date]"));
  const lines = [];

  dates.forEach(date => {
    const input = inputs.find(item => item.dataset.eventDate === date);
    const value = input?.value.trim() || "";
    if(value) lines.push(`${formatChineseDate(date)}\n${value}`);
  });

  return lines.join("\n\n");
}

function parseEventNotes(text, report){
  const raw = String(text || "").trim();
  const result = {};
  if(!raw) return result;

  const year = getReportYear(report);
  const lines = raw.split(/\r?\n/);
  let currentDate = "";
  let foundDateHeading = false;

  lines.forEach(line => {
    const match = line.trim().match(/^(\d{1,2})月(\d{1,2})日$/);
    if(match){
      currentDate = `${year}-${String(match[1]).padStart(2, "0")}-${String(match[2]).padStart(2, "0")}`;
      foundDateHeading = true;
      result[currentDate] = result[currentDate] || [];
      return;
    }
    if(currentDate) result[currentDate].push(line);
  });

  Object.keys(result).forEach(date => {
    result[date] = result[date].join("\n").trim();
  });

  if(!foundDateHeading){
    const firstDate = getDateRange(report.start_date, report.end_date)[0];
    if(firstDate) result[firstDate] = raw;
  }

  return result;
}

function renderEditorMembers(report){
  const box = document.getElementById("editor-member-list");
  if(!box) return;

  sortItems(report);
  const items = report.weekly_report_items || [];
  const owner = isDrawclubOwner();
  // Consolidate the legacy category before any edits so toggling cannot revive it.
  for(const item of items){
    item.reflection_dates = getReflectionDates(item);
    delete item.deep_reflection_dates;
  }

  if(!items.length){
    box.innerHTML = `<div class="weekly-empty">暂无成员</div>`;
    return;
  }

  box.innerHTML = items.map((item, index) => `
<div class="editor-member-card">
  <div class="editor-member-title">
    <strong>${escapeHtml(item.display_name || "匿名")}</strong>
    ${owner ? `<button class="editor-remove-member" data-index="${index}" type="button">删除</button>` : ""}
  </div>

  <div class="weekly-xp-compact-entry">
    <div class="weekly-xp-compact-help">点日期切换绘画打卡 · <b>反</b>：点击开启 / 取消（+10） · <b>挑</b>：开启后可单独修改经验值（默认 +5）</div>
    <div class="weekly-xp-date-grid">${renderEditorDateGrid(report, item, index)}</div>
    <div class="weekly-xp-totals" data-xp-total-index="${index}">${renderXpTotal(item, report)}</div>
  </div>

  <label>代表图
    <div class="editor-cover-box">
      ${item.cover_image_url ? `<img src="${escapeAttr(item.cover_image_url)}">` : `<div>暂无图片</div>`}
      <button data-upload-index="${index}" type="button">上传</button>
    </div>
  </label>

  <label>总结<textarea data-summary-index="${index}">${escapeHtml(item.summary || "")}</textarea></label>
  <label>称号<input data-title-index="${index}" value="${escapeHtml(item.nickname_title || "")}"></label>
</div>`).join("");

  bindEditorMemberEvents(report);
}

function renderEditorDateGrid(report, item, index){
  return getDateRange(report.start_date, report.end_date).map(date => {
    const drawn = (item.checkin_dates || []).includes(date);
    const reflected = getReflectionDates(item).includes(date);
    const challenge = (item.challenge_dates || []).includes(date);
    const challengeXp = getChallengeXpForDate(item, date, report);
    const reflectHint = reflected ? "有效反思 +10" : "未记录反思";
    return `
      <div class="weekly-xp-date-cell" data-xp-cell="${index}|${date}">
        <button type="button" class="weekly-xp-date-draw ${drawn ? "is-on" : ""}"
          data-xp-date-index="${index}" data-xp-date="${date}" data-xp-action="draw"
          aria-pressed="${drawn}" title="${date} 绘画打卡"><span>${date.slice(5)}</span><small>${drawn ? "✓" : "·"}</small></button>
        <div class="weekly-xp-date-subactions">
          <button type="button" class="weekly-xp-date-mini is-reflect ${reflected ? "is-on" : ""}"
            data-xp-date-index="${index}" data-xp-date="${date}" data-xp-action="reflect"
            aria-pressed="${reflected}" aria-label="${date} ${reflectHint}，点击切换" title="${reflectHint}">反</button>
          <button type="button" class="weekly-xp-date-mini is-challenge ${challenge ? "is-on" : ""}"
            data-xp-date-index="${index}" data-xp-date="${date}" data-xp-action="challenge"
            aria-pressed="${challenge}" title="${date} 主题挑战 +${challengeXp} 经验值">挑</button>
        </div>
        <label class="weekly-xp-challenge-points ${challenge ? "is-visible" : ""}">
          <span aria-hidden="true">+</span>
          <input type="number" min="0" max="1000" step="1" inputmode="numeric"
            data-xp-challenge-index="${index}" data-xp-challenge-date="${date}"
            value="${challengeXp}" ${challenge ? "" : "disabled"}
            aria-label="${date} 单次挑战经验值">
        </label>
      </div>`;
  }).join("");
}

function renderXpTotal(item, report){
  const reflectiveDays = new Set(getReflectionDates(item));
  return `本期 ${calcWeeklyXp(item, report)} 经验值 · 打卡 ${new Set(item.checkin_dates || []).size} 天 · 反思 ${reflectiveDays.size} 天 · 挑战 ${new Set(item.challenge_dates || []).size} 天`;
}

function refreshXpDateCell(cell, item, date, report){
  if(!cell) return;
  const draw = (item.checkin_dates || []).includes(date);
  const reflected = getReflectionDates(item).includes(date);
  const challenge = (item.challenge_dates || []).includes(date);
  const drawBtn = cell.querySelector('[data-xp-action="draw"]');
  const reflectionBtn = cell.querySelector('[data-xp-action="reflect"]');
  const challengeBtn = cell.querySelector('[data-xp-action="challenge"]');
  if(drawBtn){
    drawBtn.classList.toggle("is-on", draw);
    drawBtn.setAttribute("aria-pressed", String(draw));
    drawBtn.querySelector("small").textContent = draw ? "✓" : "·";
  }
  if(reflectionBtn){
    reflectionBtn.classList.toggle("is-on", reflected);
    reflectionBtn.setAttribute("aria-pressed", String(reflected));
    const hint = reflected ? "有效反思 +10" : "未记录反思";
    reflectionBtn.title = hint;
    reflectionBtn.setAttribute("aria-label", `${date} ${hint}，点击切换`);
  }
  if(challengeBtn){
    challengeBtn.classList.toggle("is-on", challenge);
    challengeBtn.setAttribute("aria-pressed", String(challenge));
    challengeBtn.title = `${date} 主题挑战 +${getChallengeXpForDate(item, date, report)} 经验值`;
  }
  const pointsField = cell.querySelector(".weekly-xp-challenge-points");
  const pointsInput = pointsField?.querySelector("input");
  pointsField?.classList.toggle("is-visible", challenge);
  if(pointsInput){
    pointsInput.disabled = !challenge;
    pointsInput.value = String(getChallengeXpForDate(item, date, report));
  }
}

function bindEditorMemberEvents(report){
  if(isDrawclubOwner()){
    document.querySelectorAll(".editor-remove-member").forEach(btn => {
      btn.onclick = () => {
        const session=document.getElementById("weekly-editor")?.weeklySession;
        if(!session||session.busy||session.pending||session.conflict)return;
        const item=report.weekly_report_items[Number(btn.dataset.index)];
        if(item?.id&&!session.removeIds.includes(item.id))session.removeIds.push(item.id);
        report.weekly_report_items.splice(Number(btn.dataset.index), 1);
        renderEditorMembers(report);
        renderEditorPoster(report);
      };
    });
  }

  document.querySelectorAll("#editor-member-list [data-xp-action]").forEach(button => {
    button.onclick = event => {
      const index = Number(button.dataset.xpDateIndex);
      const date = button.dataset.xpDate;
      const action = button.dataset.xpAction;
      const item = report.weekly_report_items[index];
      if(!item || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return;

      const session=document.getElementById("weekly-editor")?.weeklySession;
      if(!session||session.busy||session.pending||session.conflict)return;
      const days=getDateRange(report.start_date,report.end_date);
      const start=session.anchor;
      const range=event.shiftKey&&start&&start.item===item&&start.action===action;
      const on=range?start.on:!hasActivity(item,date,action);
      const a=range?days.indexOf(start.date):-1,b=days.indexOf(date);
      if(a>=0&&b>=0){
        for(const d of days.slice(Math.min(a,b),Math.max(a,b)+1))setActivity(item,d,action,on);
        renderEditorMembers(report);renderEditorPoster(report);persistLegacy(document.getElementById("weekly-editor"));return;
      }
      setActivity(item,date,action,on);
      session.anchor={item,date,action,on};

      refreshXpDateCell(button.closest(".weekly-xp-date-cell"), item, date, report);
      const total = document.querySelector(`[data-xp-total-index="${index}"]`);
      if(total) total.textContent = renderXpTotal(item, report);
      if(action === "draw") renderEditorPoster(report);
    };
  });

  document.querySelectorAll("#editor-member-list [data-xp-challenge-date]").forEach(input => {
    input.onchange = () => {
      const index = Number(input.dataset.xpChallengeIndex);
      const date = input.dataset.xpChallengeDate;
      const item = report.weekly_report_items[index];
      if(!item || !(item.challenge_dates || []).includes(date)) return;

      const raw = input.value.trim();
      const value = Number(raw);
      if(!raw || !Number.isInteger(value) || value < 0 || value > 1000){
        input.value = String(getChallengeXpForDate(item, date, report));
        window.showToast?.("单次挑战经验值请输入 0～1000 之间的整数", "输入无效", "error");
        return;
      }

      item.challenge_xp_overrides = { ...(item.challenge_xp_overrides || {}) };
      if(value === DEFAULT_CHALLENGE_XP){
        delete item.challenge_xp_overrides[date]; // 恢复单次挑战默认 +5
      }else{
        item.challenge_xp_overrides[date] = normalizeChallengeXp(value);
      }
      refreshXpDateCell(input.closest(".weekly-xp-date-cell"), item, date, report);
      const total = document.querySelector(`[data-xp-total-index="${index}"]`);
      if(total) total.textContent = renderXpTotal(item, report);
    };
  });

  document.querySelectorAll("[data-summary-index]").forEach(input => {
    input.oninput = () => {
      report.weekly_report_items[Number(input.dataset.summaryIndex)].summary = input.value;
      renderEditorPoster(report);
    };
  });

  document.querySelectorAll("[data-title-index]").forEach(input => {
    input.oninput = () => {
      report.weekly_report_items[Number(input.dataset.titleIndex)].nickname_title = input.value;
      renderEditorPoster(report);
    };
  });

  document.querySelectorAll("[data-upload-index]").forEach(btn => {
    btn.onclick = () => {
      const index = Number(btn.dataset.uploadIndex);
      const input = document.createElement("input");
      input.type = "file";
      input.accept = "image/*";
      input.onchange = async e => {
        const file = e.target.files[0];
        if(!file) return;
        const modal=document.getElementById("weekly-editor"),session=modal?.weeklySession;
        if(!session||session.busy||session.pending||session.conflict)return;
        const target=report.weekly_report_items[index];
        if(!target)return;
        session.busy=true;updateLegacyControls(modal);btn.textContent="上传中...";
        try{
          const url=await uploadWeeklyCover(window.__sb,file);
          if(url){target.cover_image_url=url;renderEditorMembers(report);renderEditorPoster(report);persistLegacy(modal,true)}
          else btn.textContent="上传";
        }catch(error){window.showToast?.(error.message,"上传失败","error")}
        finally{session.busy=false;updateLegacyControls(modal)}
      };
      input.click();
    };
  });
}

function renderEditorPoster(report){
  const box = document.getElementById("editor-poster");
  if(!box) return;
  renderWeeklyPoster(report, box, { columns: report.poster_columns || editorColumns });
}

function renderColumnOptions(selected){
  let html = "";
  for(let i = 6; i <= 18; i++){
    html += `<option value="${i}" ${Number(selected) === i ? "selected" : ""}>${i}</option>`;
  }
  return html;
}

function sortItems(report){
  report.weekly_report_items = (report.weekly_report_items || []).sort((a, b) => {
    return (a.display_name || "").localeCompare(b.display_name || "", "zh-CN");
  });
}

function setText(id, value){
  const el = document.getElementById(id);
  if(el) el.textContent = value;
}

function getDateRange(start, end){
  const result = [];
  if(!start || !end) return result;

  let d = new Date(start + "T00:00:00");
  const last = new Date(end + "T00:00:00");
  if(Number.isNaN(d.getTime()) || Number.isNaN(last.getTime()) || d > last) return result;

  while(d <= last){
    result.push(formatDate(d));
    d.setDate(d.getDate() + 1);
  }
  return result;
}

function addDays(dateString, amount){
  const date = new Date(dateString + "T00:00:00");
  date.setDate(date.getDate() + amount);
  return formatDate(date);
}

function formatDate(date){
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function formatChineseDate(dateString){
  const date = new Date(dateString + "T00:00:00");
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function getReportYear(report){
  const date = new Date((report.start_date || formatDate(new Date())) + "T00:00:00");
  return date.getFullYear();
}

function normalizeColor(value){
  const color = String(value || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#ff6a16";
}

function escapeAttr(value){
  return escapeHtml(value).replaceAll("`", "&#096;");
}

function escapeHtml(value){
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function calcWeeklyXp(item, report){
  const d = new Set(item.checkin_dates || []);
  const reflection = new Set(getReflectionDates(item));
  const events = new Set(item.challenge_dates || []);
  const challengeTotal = [...events].reduce(
    (total, date) => total + getChallengeXpForDate(item, date, report), 0
  );
  return d.size * 10 + reflection.size * 10 + challengeTotal;
}
