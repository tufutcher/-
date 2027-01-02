import { uploadImage } from "../api/storage.js";
import { deleteWeeklyProxyCheckinAfterFill } from "../api/weekly_report.js";
import {
  createCheckin,
  addCheckinImage,
  loadCheckins,
  adminDeleteCheckinWithImages
} from "../api/checkin.js";
import {
  buildArtworksFromCheckins,
  getArtworkCover
} from "./artwork.js";

export const TAG_CATEGORIES = {
  "内容": ["生物", "场景", "人物", "物件"],
  "类型": ["练习", "过程", "设计", "同人"],
  "完成度": ["草稿", "线稿", "上色", "完成稿"]
};

const CUSTOM_TAG_STORAGE_KEY = "drawclub_custom_tags_v1";
const PROGRESS_LABELS = ["作品", "草稿", "线稿", "上色", "完成稿"];

const NOTE_PLACEHOLDERS = [
  "遇到了什么难点？作画过程是否顺利？",
  "这张画的灵感是哪来的？",
  "哪个环节卡了最久？",
  "比起上一次，这次有什么不一样？",
  "画完之后觉得最满意的部分是？"
];

let pendingImages = [];
let globalTags = [];
let selectedImageId = null;

let checkinModalOptions = {
  presetDate: "",
  proxyCheckinId: "",
  onSuccess: null
};

export function getTagCategories(){
  const customMap = loadCustomTagMap();
  const result = {};

  Object.keys(TAG_CATEGORIES).forEach(cat => {
    const presets = TAG_CATEGORIES[cat] || [];
    const custom = customMap[cat] || [];
    result[cat] = Array.from(new Set([...presets, ...custom]));
  });

  return result;
}

export function isCustomTag(category, tag){
  return (loadCustomTagMap()[category] || []).includes(tag);
}

export function addCustomTag(category, value){
  const tag = normalizeCustomTag(value);

  if(!tag || !TAG_CATEGORIES[category]){
    return "";
  }

  const customMap = loadCustomTagMap();
  const current = customMap[category] || [];
  const preset = TAG_CATEGORIES[category] || [];

  if(!preset.includes(tag) && !current.includes(tag)){
    customMap[category] = [...current, tag];
    saveCustomTagMap(customMap);
  }

  return tag;
}

export function deleteCustomTag(category, tag){
  const customMap = loadCustomTagMap();

  if(!customMap[category]){
    return;
  }

  customMap[category] = customMap[category].filter(item => item !== tag);
  saveCustomTagMap(customMap);
}

function loadCustomTagMap(){
  const empty = Object.fromEntries(
    Object.keys(TAG_CATEGORIES).map(cat => [cat, []])
  );

  try{
    const raw = localStorage.getItem(CUSTOM_TAG_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : {};

    Object.keys(TAG_CATEGORIES).forEach(cat => {
      const values = Array.isArray(parsed[cat]) ? parsed[cat] : [];
      empty[cat] = values.map(normalizeCustomTag).filter(Boolean);
    });
  }catch(err){
    console.warn("load custom tags failed", err);
  }

  return empty;
}

function saveCustomTagMap(map){
  try{
    localStorage.setItem(CUSTOM_TAG_STORAGE_KEY, JSON.stringify(map));
  }catch(err){
    console.warn("save custom tags failed", err);
  }
}

function normalizeCustomTag(value){
  return String(value || "")
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, " ")
    .slice(0, 12);
}

// 发布打卡弹窗：选图、设日期、打标签、提交记录
export function openCheckinModal(options = {}){
  closeExistingModal();
  resetDraft();

  checkinModalOptions = {
    presetDate: options.presetDate || "",
    proxyCheckinId: options.proxyCheckinId || "",
    onSuccess: typeof options.onSuccess === "function"
      ? options.onSuccess
      : null
  };

  const modal = createCheckinModal();
  document.body.appendChild(modal);

  initDateInput();
  bindModalBaseEvents(modal);
  renderImgList();
}

function closeExistingModal(){
  const old = document.getElementById("checkin-modal");
  if(old) old.remove();
}

function resetDraft(){
  pendingImages = [];
  globalTags = [];
  selectedImageId = null;
}

function createCheckinModal(){
  const modal = document.createElement("div");
  modal.id = "checkin-modal";
  modal.className = "modal-bg";

  const isProxyFill = !!checkinModalOptions.presetDate;

  modal.innerHTML = `
    <div class="modal-card">
      <h3>${isProxyFill ? "补录这天打卡" : "本次打卡"}</h3>

      ${
        isProxyFill
        ? `
          <div class="hint-text">
            这是从周报代录打卡进入的补录。提交后，这一天的周报占位打卡会自动消失。
          </div>
        `
        : ""
      }

      <div class="ci-date-row">
        <label for="ci-date">打卡日期</label>
        <input type="date" id="ci-date">
      </div>

      <label class="ci-upload-empty" id="ci-upload-empty" for="ci-files">
        <span>＋</span>
        <em>支持多选图片</em>
        <input type="file" id="ci-files" accept="image/*" multiple />
      </label>

      <div id="ci-img-list"></div>
      <div id="ci-tag-panel"></div>

      <label>创作反思（选填）</label>
      <textarea id="ci-note" placeholder="${randomPlaceholder()}"></textarea>

      <div class="hint-text">
        填写创作感想即记录当天反思（+10 XP）。同一天多次填写或已有管理员反思记录，不重复计分。
      </div>

      <button id="ci-submit">提交打卡</button>
      <button id="ci-cancel" class="secondary">取消</button>
    </div>
  `;

  return modal;
}

function randomPlaceholder(){
  return NOTE_PLACEHOLDERS[Math.floor(Math.random() * NOTE_PLACEHOLDERS.length)];
}

function initDateInput(){
  const dateInput = document.getElementById("ci-date");
  if(!dateInput) return;

  const today = localTodayString();
  let pickedDate = checkinModalOptions.presetDate || today;

  if(pickedDate > today){
    pickedDate = today;
  }

  dateInput.value = pickedDate;
  dateInput.max = today;
}

function bindModalBaseEvents(modal){
  modal.onclick = (e) => {
    if(e.target === modal){
      modal.remove();
    }
  };

  document.getElementById("ci-cancel").onclick = () => {
    modal.remove();
  };

  document.getElementById("ci-files").onchange = async (e) => {
    await addFilesToDraft(e.target.files);
    e.target.value = "";
  };

  document.getElementById("ci-submit").onclick = () => {
    submitCheckin(modal);
  };
}

async function addFilesToDraft(fileList){
  const files = Array.from(fileList || []);

  for(const file of files){
    const preview = await readAsDataUrl(file);
    const tags = [...globalTags];

    pendingImages.push({
      id: createImageId(),
      artwork_id: createArtworkId(),
      artworkMode: "new",
      existingArtworkId: "",
      progress_label: inferProgressLabel(tags),
      progress_order: pendingImages.length,
      file,
      preview,
      tags,
      customTags: false
    });
  }

  renderImgList();
}

function createImageId(){
  return "img_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
}

function createArtworkId(){
  if(window.crypto?.randomUUID){
    return window.crypto.randomUUID();
  }

  return "art_" + Date.now() + "_" + Math.random().toString(36).slice(2, 10);
}

function readAsDataUrl(file){
  return new Promise((resolve) => {
    const reader = new FileReader();

    reader.onload = (e) => {
      resolve(e.target.result);
    };

    reader.readAsDataURL(file);
  });
}

function localTodayString(){
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function renderImgList(){
  const wrap = document.getElementById("ci-img-list");
  const tagPanel = document.getElementById("ci-tag-panel");
  const uploadEmpty = document.getElementById("ci-upload-empty");

  if(uploadEmpty){
    uploadEmpty.hidden = pendingImages.length > 0;
  }

  if(!wrap || !tagPanel) return;

  if(!pendingImages.length){
    selectedImageId = null;
    wrap.innerHTML = "";
    tagPanel.innerHTML = "";
    return;
  }

  renderThumbGrid(wrap);
  renderTagPanel(tagPanel);
  bindImageListEvents(wrap, tagPanel);
}

function renderThumbGrid(wrap){
  const gridHtml = pendingImages.map((img, index) => {
    const selectedClass = img.id === selectedImageId ? " selected" : "";
    const customMark = img.customTags ? '<span class="ci-custom-mark">单独</span>' : "";
    const progressMark = `<span class="ci-progress-mark">${escapeHtml(img.progress_label || "作品")}</span>`;
    const pointer = img.id === selectedImageId ? '<span class="ci-thumb-pointer"></span>' : "";

    return `
      <button class="ci-thumb${selectedClass}" data-id="${escapeAttr(img.id)}" type="button">
        <img src="${img.preview}">
        <span class="ci-thumb-num">${index + 1}</span>
        ${customMark}
        ${progressMark}
        <span class="ci-thumb-remove" data-remove-id="${escapeAttr(img.id)}">×</span>
        ${pointer}
      </button>
    `;
  }).join("");

  wrap.innerHTML = `
    <div class="ci-thumb-grid">
      ${gridHtml}

      <label class="ci-thumb ci-add-thumb" for="ci-files-more">
        <span>＋</span>
        <input type="file" id="ci-files-more" accept="image/*" multiple>
      </label>
    </div>
  `;
}

function renderTagPanel(tagPanel){
  const selected = getSelectedImage();

  if(selected){
    tagPanel.innerHTML = `
      <div class="ci-tag-box single">
        <div class="ci-section-title">单张标签</div>
        ${renderArtworkSettings(selected)}
        ${renderTagGroups(selected.tags, "single")}

        <div class="ci-single-actions">
          <button id="ci-back-global" class="ci-icon-btn" type="button" title="返回套用标签">×</button>
          <button id="ci-reset-tags" class="ci-icon-btn" type="button" title="恢复统一标签">↻</button>
        </div>
      </div>
    `;

    return;
  }

  tagPanel.innerHTML = `
    <div class="ci-tag-box">
      <div class="ci-section-title">套用标签</div>
      <div class="hint-text ci-tag-hint">选择的标签会套用到所有图片。点击图片可单独修改。</div>
      ${renderGlobalArtworkHint()}
      ${renderTagGroups(globalTags, "global")}
    </div>
  `;
}

function renderGlobalArtworkHint(){
  return `
    <div class="ci-artwork-hint">
      每张图片会默认生成一个独立作品。点击图片后，可把它设成已有作品的某个进度。
    </div>
  `;
}

function renderArtworkSettings(selected){
  const artworks = getAvailableArtworks().filter(artwork => artwork.id !== selected.artwork_id);
  const canJoin = artworks.length > 0;
  const mode = selected.artworkMode === "existing" && canJoin ? "existing" : "new";

  if(mode !== selected.artworkMode){
    selected.artworkMode = mode;
  }

  const selectedExistingId = selected.existingArtworkId || artworks[0]?.id || "";

  if(mode === "existing" && !selected.existingArtworkId && selectedExistingId){
    selected.existingArtworkId = selectedExistingId;
  }

  const artworkOptions = artworks.slice(0, 40).map(artwork => {
    const cover = getArtworkCover(artwork);
    const label = `${fmtShortDate(artwork.created_at)} · ${cover?.progress_label || "作品"}`;

    return `<option value="${escapeAttr(artwork.id)}" ${artwork.id === selectedExistingId ? "selected" : ""}>${escapeHtml(label)}</option>`;
  }).join("");

  return `
    <div class="ci-artwork-panel">
      <div class="ci-artwork-row">
        <label>作品关系</label>
        <select id="ci-artwork-mode" class="ci-artwork-select">
          <option value="new" ${mode === "new" ? "selected" : ""}>新作品</option>
          <option value="existing" ${mode === "existing" ? "selected" : ""} ${canJoin ? "" : "disabled"}>加入已有作品</option>
        </select>
      </div>

      ${mode === "existing" ? `
        <div class="ci-artwork-row">
          <label>已有作品</label>
          <select id="ci-existing-artwork" class="ci-artwork-select">
            ${artworkOptions}
          </select>
        </div>
      ` : ""}

      <div class="ci-artwork-row">
        <label>当前进度</label>
        <select id="ci-progress-label" class="ci-artwork-select">
          ${PROGRESS_LABELS.map(label => `
            <option value="${escapeAttr(label)}" ${selected.progress_label === label ? "selected" : ""}>${escapeHtml(label)}</option>
          `).join("")}
        </select>
      </div>
    </div>
  `;
}

function bindImageListEvents(wrap, tagPanel){
  const moreInput = document.getElementById("ci-files-more");

  if(moreInput){
    moreInput.onchange = async (e) => {
      await addFilesToDraft(e.target.files);
      e.target.value = "";
    };
  }

  wrap.querySelectorAll(".ci-thumb").forEach(btn => {
    btn.onclick = (e) => {
      if(e.target.classList.contains("ci-thumb-remove")) return;

      selectedImageId = btn.dataset.id;
      renderImgList();
    };
  });

  wrap.querySelectorAll(".ci-thumb-remove").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      removePendingImage(btn.dataset.removeId);
    };
  });

  bindArtworkSettingEvents();

  tagPanel.querySelectorAll(".ci-custom-tag-delete").forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      const tag = btn.dataset.customTag;
      deleteCustomTag(btn.dataset.customCat, tag);
      removeTagFromDraft(tag);
      renderImgList();
    };
  });

  tagPanel.querySelectorAll(".ci-custom-tag-form").forEach(form => {
    form.onsubmit = (e) => {
      e.preventDefault();
      const input = form.querySelector("input");
      const tag = addCustomTag(form.dataset.customCat, input?.value);

      if(!tag){
        return;
      }

      if(form.dataset.mode === "single"){
        toggleSingleTag(tag);
      }else{
        toggleGlobalTag(tag);
      }
    };
  });

  tagPanel.querySelectorAll('.preset-tag[data-mode="global"]').forEach(btn => {
    btn.onclick = () => {
      toggleGlobalTag(btn.dataset.tag);
    };
  });

  tagPanel.querySelectorAll('.preset-tag[data-mode="single"]').forEach(btn => {
    btn.onclick = () => {
      toggleSingleTag(btn.dataset.tag);
    };
  });

  const backBtn = document.getElementById("ci-back-global");
  if(backBtn){
    backBtn.onclick = () => {
      selectedImageId = null;
      renderImgList();
    };
  }

  const resetBtn = document.getElementById("ci-reset-tags");
  if(resetBtn){
    resetBtn.onclick = resetSelectedImageTags;
  }
}

function bindArtworkSettingEvents(){
  const selected = getSelectedImage();
  if(!selected) return;

  const modeSelect = document.getElementById("ci-artwork-mode");
  if(modeSelect){
    modeSelect.onchange = () => {
      selected.artworkMode = modeSelect.value === "existing" ? "existing" : "new";

      if(selected.artworkMode === "new"){
        selected.existingArtworkId = "";
      }else if(!selected.existingArtworkId){
        const first = getAvailableArtworks().find(artwork => artwork.id !== selected.artwork_id);
        selected.existingArtworkId = first?.id || "";
      }

      renderImgList();
    };
  }

  const existingSelect = document.getElementById("ci-existing-artwork");
  if(existingSelect){
    existingSelect.onchange = () => {
      selected.existingArtworkId = existingSelect.value || "";
      renderImgList();
    };
  }

  const progressSelect = document.getElementById("ci-progress-label");
  if(progressSelect){
    progressSelect.onchange = () => {
      selected.progress_label = progressSelect.value || "作品";
      renderImgList();
    };
  }
}

function removePendingImage(id){
  pendingImages = pendingImages.filter(img => img.id !== id);

  if(selectedImageId === id){
    selectedImageId = null;
  }

  renderImgList();
}

function toggleGlobalTag(tag){
  globalTags = toggleTag(globalTags, tag);

  pendingImages = pendingImages.map(img => {
    if(img.customTags) return img;

    return {
      ...img,
      tags: [...globalTags],
      progress_label: inferProgressLabel(globalTags, img.progress_label)
    };
  });

  renderImgList();
}

function toggleSingleTag(tag){
  const selected = getSelectedImage();
  if(!selected) return;

  selected.tags = toggleTag(selected.tags, tag);
  selected.progress_label = inferProgressLabel(selected.tags, selected.progress_label);
  selected.customTags = true;

  renderImgList();
}

function resetSelectedImageTags(){
  const selected = getSelectedImage();
  if(!selected) return;

  selected.tags = [...globalTags];
  selected.progress_label = inferProgressLabel(globalTags, selected.progress_label);
  selected.customTags = false;

  renderImgList();
}

function removeTagFromDraft(tag){
  globalTags = globalTags.filter(item => item !== tag);
  pendingImages = pendingImages.map(img => ({
    ...img,
    tags: (img.tags || []).filter(item => item !== tag)
  }));
}

function getSelectedImage(){
  return pendingImages.find(img => img.id === selectedImageId);
}

function toggleTag(list, tag){
  return list.includes(tag)
    ? list.filter(x => x !== tag)
    : [...list, tag];
}

function inferProgressLabel(tags = [], current = "作品"){
  const matched = PROGRESS_LABELS.find(label => label !== "作品" && tags.includes(label));

  if(matched){
    return matched;
  }

  return current || "作品";
}

function getAvailableArtworks(){
  const appState = window.state || {};
  const user = window.__user;
  const profile = appState.profile;
  const source = appState.profileCheckins?.length
    ? appState.profileCheckins
    : (appState.checkins || []);

  if(!user || !source.length){
    return [];
  }

  return buildArtworksFromCheckins(source)
    .filter(artwork => {
      if(artwork.user_id === user.id) return true;
      if(profile?.member_id && artwork.member_id === profile.member_id) return true;
      return false;
    })
    .filter(artwork => getArtworkCover(artwork)?.image_url)
    .slice(0, 80);
}

function fmtShortDate(date){
  if(!date) return "未知日期";

  const d = new Date(date);
  if(Number.isNaN(d.getTime())) return "未知日期";

  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function renderTagGroups(activeTags, mode){
  const categories = getTagCategories();

  return Object.keys(categories).map(cat => {
    const opts = categories[cat].map(tag => {
      const onClass = activeTags.includes(tag) ? " on" : "";
      const customClass = isCustomTag(cat, tag) ? " custom" : "";
      const deleteButton = customClass
        ? `<button class="ci-custom-tag-delete" data-custom-cat="${escapeAttr(cat)}" data-custom-tag="${escapeAttr(tag)}" type="button" title="删除自定义标签">×</button>`
        : "";

      return `
        <span class="preset-tag${onClass}${customClass}" data-mode="${mode}" data-tag="${escapeAttr(tag)}">
          ${escapeHtml(tag)}
          ${deleteButton}
        </span>
      `;
    }).join("");

    return `
      <div class="ci-tag-row">
        <div class="ci-tag-label">${escapeHtml(cat)}</div>
        <div class="ci-tag-options">
          ${opts}
          <form class="ci-custom-tag-form" data-mode="${mode}" data-custom-cat="${escapeAttr(cat)}">
            <input class="ci-custom-tag-input" maxlength="12" placeholder="＋自定义">
            <button type="submit">加</button>
          </form>
        </div>
      </div>
    `;
  }).join("");
}

async function submitCheckin(modal){
  const sb = window.__sb;
  const user = window.__user;

  if(!canSubmit(sb, user)) return;

  const note = document.getElementById("ci-note").value.trim();
  const createdAt = getPickedCreatedAt();
  if(!createdAt) return;

  const btn = document.getElementById("ci-submit");
  setSubmitState(btn, true, "🖼️ 上传图片中...");

  const uploadedImages = await uploadPendingImages(sb, user, btn);
  if(!uploadedImages) return;

  btn.textContent = "🧾 创建打卡中...";

  const username = await loadCurrentUsername(sb, user.id);
  const memberId = window.state?.profile?.member_id || null;
  const checkin = await createCheckin(sb, user.id, username, note, createdAt, memberId);

  if(!checkin){
    await rollbackUploadedImages(sb, uploadedImages);
    setSubmitState(btn, false, "提交打卡");
    window.showToast?.("打卡创建失败，已取消本次提交。", "提交失败", "error");
    return;
  }

  btn.textContent = "🏷️ 保存标签中...";

  const saved = await saveImageRecords(sb, checkin, user, uploadedImages);

  if(!saved){
    const rolledBack = await rollbackCheckin(sb, checkin, user.id, uploadedImages);
    setSubmitState(btn, false, "提交打卡");
    if(rolledBack){
      window.showToast?.("图片记录保存失败，本次打卡已取消。", "保存失败", "error");
    }else{
      window.showToast?.("回滚未完成，部分记录可能仍在页面或回收站中，请检查后重试。", "需要检查", "error");
    }
    return;
  }

  btn.textContent = "✨ 完成！";

  modal.remove();
  window.showConfettiSuccess?.("打卡成功！");

  if(checkinModalOptions.proxyCheckinId){
    const cleared = await deleteWeeklyProxyCheckinAfterFill(
      sb, checkinModalOptions.proxyCheckinId, user.id, createdAt
    );
    if(!cleared){
      window.showToast?.("正式打卡已成功，但旧周报占位未清理。请联系管理员处理。", "需要检查", "error");
    }
  }

  await refreshCheckins(sb);

  if(checkinModalOptions.onSuccess){
    checkinModalOptions.onSuccess(checkin);
  }
}

function canSubmit(sb, user){
  if(!sb || !user){
    window.showToast?.("请先登录后再打卡。", "还不能打卡", "error");
    return false;
  }

  if(!pendingImages.length){
    window.showToast?.("请至少选择一张图片。", "还没有作品", "error");
    return false;
  }

  return true;
}

function getPickedCreatedAt(){
  const dateInput = document.getElementById("ci-date");
  const pickedDate = dateInput?.value || localTodayString();
  const today = localTodayString();

  if(pickedDate > today){
    window.showToast?.("不能选择未来日期。", "日期不对", "error");
    return "";
  }

  return pickedDate + "T12:00:00";
}

function setSubmitState(btn, disabled, text){
  btn.disabled = disabled;
  btn.textContent = text;
}

async function uploadPendingImages(sb, user, btn){
  const uploadedImages = [];

  for(const img of pendingImages){
    const path = createStoragePath(user.id, img.file.name);
    const url = await uploadImage(sb, img.file, path);

    if(!url){
      await rollbackUploadedImages(sb, uploadedImages);
      setSubmitState(btn, false, "提交打卡");
      window.showToast?.("有图片上传失败，本次打卡没有提交。\n请重新选择图片后再试。", "上传失败", "error");
      return null;
    }

    uploadedImages.push({
      url,
      path,
      tags: img.tags,
      artwork_id: img.artworkMode === "existing" && img.existingArtworkId
        ? img.existingArtworkId
        : img.artwork_id,
      progress_label: img.progress_label || inferProgressLabel(img.tags),
      progress_order: img.progress_order || 0
    });
  }

  return uploadedImages;
}

function createStoragePath(userId, fileName){
  const safeFileName = fileName.replace(/[^\w.\-]/g, "_");
  const random = Math.random().toString(36).slice(2, 8);

  return userId + "/" + Date.now() + "_" + random + "_" + safeFileName;
}

async function loadCurrentUsername(sb, userId){
  const { data: profile } = await sb
    .from("profiles")
    .select("username")
    .eq("id", userId)
    .single();

  return profile?.username || "匿名";
}

async function saveImageRecords(sb, checkin, user, uploadedImages){
  for(const img of uploadedImages){
    const imageRecord = await addCheckinImage(
      sb,
      checkin.id,
      user.id,
      img.url,
      img.path,
      img.tags,
      {
        artwork_id: img.artwork_id,
        progress_label: img.progress_label,
        progress_order: img.progress_order,
        progress_date: checkin.created_at,
        is_artwork_cover: true
      }
    );

    if(!imageRecord) return false;
  }

  return true;
}

async function rollbackUploadedImages(sb, uploadedImages){
  if(uploadedImages.length){
    await sb.storage.from("art").remove(uploadedImages.map(x => x.path));
  }
}

async function rollbackCheckin(sb, checkin, userId, uploadedImages){
  const isOwner = window.state?.profile?.admin_role === "owner"
    && window.state?.user?.id === userId;
  if(isOwner){
    // Owner deletions must pass password verification and remain recoverable.
    return await adminDeleteCheckinWithImages(sb, checkin.id);
  }

  const {data,error}=await sb.from("checkins")
    .delete()
    .eq("id",checkin.id)
    .eq("user_id",userId)
    .select("id")
    .maybeSingle();
  if(error || !data){
    console.error("check-in rollback failed:",error);
    return false;
  }
  await rollbackUploadedImages(sb,uploadedImages);
  return true;
}

async function refreshCheckins(sb){
  const freshCheckins = await loadCheckins(sb);

  if(window.setState){
    window.setState({
      checkins: freshCheckins
    });
  }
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
