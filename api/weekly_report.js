import { requireOwnerPassword, isDrawclubOwner } from "./admin_security.js";
import { uploadImage } from "./storage.js";
import { DEFAULT_CHALLENGE_XP, normalizeChallengeXp, getReflectionDates } from "../modules/xp_rules.js";

export function normalizeName(name){
  return String(name || "")
    .trim()
    .replace(/\s+/g, "")
    .toLowerCase();
}

export async function loadMembers(sb){
  const { data, error } = await sb
    .from("members")
    .select("*")
    .order("created_at", { ascending: true });

  if(error){
    console.error("loadMembers error:", error);
    return [];
  }

  return data || [];
}

export async function findOrCreateMember(sb, displayName){
  const name = String(displayName || "").trim();

  if(!name){
    return null;
  }

  const normalizedName = normalizeName(name);

  const { data: existing, error: findErr } = await sb
    .from("members")
    .select("*")
    .eq("normalized_name", normalizedName)
    .maybeSingle();

  if(findErr){
    console.error("find member error:", findErr);
    return null;
  }

  if(existing){
    return existing;
  }

  const { data: created, error: createErr } = await sb
    .from("members")
    .insert({
      display_name: name,
      normalized_name: normalizedName
    })
    .select()
    .single();

  if(createErr){
    console.error("create member error:", createErr);
    return null;
  }

  return created;
}

export async function loadWeeklyReports(sb){
  const { data, error } = await sb
    .from("weekly_reports")
    .select(`
      *,
      weekly_report_items(*)
    `)
    .order("start_date", { ascending: false });

  if(error){
    console.error("loadWeeklyReports error:", error);
    return [];
  }

  return data || [];
}

export async function createWeeklyReport(sb, report){
  const { data, error } = await sb
    .from("weekly_reports")
    .insert({
      title: report.title || "本周创作报告",
      start_date: report.start_date,
      end_date: report.end_date,
      theme_color: report.theme_color || "#ff6a16",
      event_notes: report.event_notes || "",
      contributors: report.contributors || "",

      poster_columns: report.poster_columns || 9,
      poster_name_font: report.poster_name_font || 28,
      poster_card_font: report.poster_card_font || 16,
      poster_event_font: report.poster_event_font || 10,
      challenge_multiplier: normalizeMultiplier(report.challenge_multiplier), // legacy DB field, not used in new scoring
      challenge_xp: normalizeChallengeXp(report.challenge_xp, DEFAULT_CHALLENGE_XP),
      hide_member_text: report.hide_member_text !== false
    })
    .select()
    .single();

  if(error){
    console.error("createWeeklyReport error:", error);
    return { data: null, error };
  }

  return { data, error: null };
}

export async function updateWeeklyReport(sb, reportId, patch){
  const payload = {};

  [
    "title",
    "start_date",
    "end_date",
    "theme_color",
    "event_notes",
    "contributors",
    "poster_columns",
    "poster_name_font",
    "poster_card_font",
    "poster_event_font",
    "challenge_multiplier", // legacy compatibility only
    "challenge_xp",
    "hide_member_text"
  ].forEach(key => {
    if(patch[key] !== undefined){
      payload[key] = patch[key];
    }
  });

  const { data, error } = await sb
    .from("weekly_reports")
    .update(payload)
    .eq("id", reportId)
    .select()
    .single();

  if(error){
    console.error("updateWeeklyReport error:", error);
    return { data: null, error };
  }

  return { data, error: null };
}

export async function deleteWeeklyReport(sb, reportId){
  if(!await requireOwnerPassword(sb,"删除整份周报")) return false;
  const { data, error } = await sb.rpc("admin_delete_weekly_report", {
    p_report_id: reportId
  });

  if(error || data !== true){
    console.error("deleteWeeklyReport error:", error);
    window.showToast?.("删除失败：" + (error?.message || "服务器未确认操作结果"), "错误", "error");
    return false;
  }
  return true;
}

export async function uploadWeeklyCover(sb, file){
  if(!file) return "";

  const safeName = file.name.replace(/[^\w.\-]/g, "_");
  const path = "weekly/" + Date.now() + "_" + safeName;

  return await uploadImage(sb, file, path);
}

export async function saveWeeklyReportItems(sb, reportId, items){
  const { error: schemaError } = await sb.from("weekly_report_items")
    .select("reflection_dates, challenge_dates, challenge_xp_overrides").limit(1);
  if(schemaError){
    console.error("weekly XP migration required:", schemaError);
    window.showToast?.("请先在 Supabase 执行 supabase-challenge-per-date-migration.sql，再保存报告。", "数据库未升级", "error");
    return null;
  }

  const { data: existingRows, error: existingError } = await sb
    .from("weekly_report_items")
    .select("*")
    .eq("report_id", reportId);
  if(existingError){
    window.showToast?.("读取现有周报成员失败：" + existingError.message, "保存失败", "error");
    return null;
  }

  const existing = existingRows || [];
  const submittedIds = new Set((items || []).map(item => item.id).filter(Boolean).map(String));
  const removed = existing.filter(item => !submittedIds.has(String(item.id)));
  if(removed.length && !isDrawclubOwner()){
    window.showToast?.("普通管理员不能删除周报成员记录。", "权限不足", "error");
    return null;
  }
  if(removed.length && !await requireOwnerPassword(sb,"从周报中删除成员记录")) return null;

  if(removed.length){
    const removedIds = removed.map(item => item.id);
    const { error: proxyDeleteError } = await sb
      .from("checkins")
      .delete()
      .eq("source", "weekly_report")
      .eq("weekly_report_id", reportId)
      .in("weekly_report_item_id", removedIds)
      .is("user_id", null)
      .is("claimed_at", null);
    if(proxyDeleteError){
      window.showToast?.("移除成员前清理周报占位失败：" + proxyDeleteError.message, "保存失败", "error");
      return null;
    }

    const { error: itemDeleteError } = await sb
      .from("weekly_report_items")
      .delete()
      .eq("report_id", reportId)
      .in("id", removedIds);
    if(itemDeleteError){
      window.showToast?.("删除周报成员失败：" + itemDeleteError.message, "保存失败", "error");
      return null;
    }
  }

  const savedItems = [];
  let proxyErrorCount = 0;
  const existingIds = new Set(existing.map(item => String(item.id)));

  for(let i = 0; i < (items || []).length; i++){
    const item = items[i];
    const member = await findOrCreateMember(sb, item.display_name);
    if(!member){
      proxyErrorCount++;
      continue;
    }

    const checkinDates = normalizeDates(item.checkin_dates);
    const reflectionDates = getReflectionDates(item);
    const challengeDates = normalizeDates(item.challenge_dates);
    const rawOverrides = item.challenge_xp_overrides && typeof item.challenge_xp_overrides === "object"
      ? item.challenge_xp_overrides : {};
    const challengeXpOverrides = {};
    for(const date of challengeDates){
      if(!Object.prototype.hasOwnProperty.call(rawOverrides, date)) continue;
      const value = Number(rawOverrides[date]);
      if(Number.isInteger(value) && value >= 0 && value <= 1000 && value !== DEFAULT_CHALLENGE_XP){
        challengeXpOverrides[date] = value;
      }
    }

    const payload = {
      report_id: reportId,
      member_id: member.id,
      display_name: member.display_name,
      cover_image_url: item.cover_image_url || "",
      cover_storage_path: item.cover_storage_path || "",
      checkin_dates: checkinDates,
      reflection_dates: reflectionDates,
      challenge_dates: challengeDates,
      challenge_xp_overrides: challengeXpOverrides,
      summary: item.summary || "",
      nickname_title: item.nickname_title || "",
      sort_order: i
    };

    let savedItem, saveError;
    if(item.id && existingIds.has(String(item.id))){
      const result = await sb.from("weekly_report_items")
        .update(payload)
        .eq("id", item.id)
        .eq("report_id", reportId)
        .select()
        .single();
      savedItem = result.data;
      saveError = result.error;
    }else{
      const result = await sb.from("weekly_report_items")
        .insert(payload)
        .select()
        .single();
      savedItem = result.data;
      saveError = result.error;
    }

    if(saveError || !savedItem){
      console.error("save weekly item error:", saveError);
      proxyErrorCount++;
      continue;
    }

    savedItems.push(savedItem);
    const proxyResult = await syncProxyCheckinsForItem(sb, {
      reportId,
      itemId: savedItem.id,
      memberId: member.id,
      displayName: member.display_name,
      dates: checkinDates,
      summary: item.summary || ""
    });
    proxyErrorCount += proxyResult.errorCount;
  }

  if(proxyErrorCount > 0){
    console.error("weekly proxy checkin sync failed count:", proxyErrorCount);
    window.showToast?.("报告已保存，但有 " + proxyErrorCount + " 项成员或占位记录未能同步，请检查后重试。", "部分保存", "error");
  }
  return savedItems;
}

async function loadWeeklyReportItems(sb, reportId){
  const { data, error } = await sb
    .from("weekly_report_items")
    .select("*")
    .eq("report_id", reportId);

  if(error){
    console.error("load weekly items error:", error);
    return [];
  }

  return data || [];
}

async function syncProxyCheckinsForItem(sb, options){
  let errorCount = 0;
  const desiredDates = new Set(options.dates || []);
  const { data: existing, error: readError } = await sb
    .from("checkins")
    .select("id,created_at")
    .eq("source", "weekly_report")
    .eq("weekly_report_id", options.reportId)
    .eq("weekly_report_item_id", options.itemId)
    .is("user_id", null)
    .is("claimed_at", null);

  if(readError){
    console.error("load weekly proxy rows error:", readError);
    return {successCount:0,errorCount:1};
  }

  const staleIds = (existing || [])
    .filter(row => !desiredDates.has(String(row.created_at || "").slice(0,10)))
    .map(row => row.id);

  if(staleIds.length){
    const {error} = await sb.from("checkins").delete().in("id", staleIds);
    if(error){
      console.error("remove stale weekly proxy rows error:", error);
      errorCount++;
    }
  }

  const created = await createProxyCheckinsForItem(sb, options);
  errorCount += created.errorCount;
  return {successCount:created.successCount,errorCount};
}

async function createProxyCheckinsForItem(sb, options){
  let successCount = 0;
  let errorCount = 0;

  for(const date of options.dates){
    const exists = await hasCheckinOnDate(
      sb,
      options.memberId,
      date
    );

    if(exists){
      continue;
    }

    const note =
      options.summary || "周报代录打卡";

    const { error } = await sb
      .from("checkins")
      .insert({
        user_id: null,
        username: options.displayName,
        note: note,
        member_id: options.memberId,
        source: "weekly_report",
        weekly_report_id: options.reportId,
        weekly_report_item_id: options.itemId,
        proxy_note: note,
        created_at: date + "T12:00:00"
      });

    if(error){
      console.error("create proxy checkin error:", error);
      errorCount++;
    }else{
      successCount++;
    }
  }

  return {
    successCount,
    errorCount
  };
}

async function hasCheckinOnDate(sb, memberId, date){
  const start = date + "T00:00:00";
  const end = date + "T23:59:59";

  const { data, error } = await sb
    .from("checkins")
    .select("id")
    .eq("member_id", memberId)
    .gte("created_at", start)
    .lte("created_at", end)
    .limit(1);

  if(error){
    console.error("check existing checkin error:", error);
    return true;
  }

  return (data || []).length > 0;
}

export async function deleteWeeklyProxyCheckinAfterFill(sb, checkinId, userId, createdAt){
  if(!sb || !checkinId || !userId || !createdAt) return false;

  const { data: proxy, error: proxyError } = await sb
    .from("checkins")
    .select("id, member_id, source, user_id, claimed_at, created_at")
    .eq("id", checkinId)
    .maybeSingle();

  if(proxyError || !proxy){
    console.error("load weekly proxy before cleanup error:", proxyError);
    return false;
  }

  if(
    proxy.source !== "weekly_report" ||
    proxy.user_id ||
    proxy.claimed_at ||
    String(proxy.created_at || "").slice(0, 10) !== String(createdAt).slice(0, 10)
  ){
    return false;
  }

  const { data: profile, error: profileError } = await sb
    .from("profiles")
    .select("member_id")
    .eq("id", userId)
    .single();

  if(profileError || !profile?.member_id || profile.member_id !== proxy.member_id){
    console.error("weekly proxy cleanup member mismatch:", profileError);
    return false;
  }

  const { data: deleted, error: deleteError } = await sb
    .from("checkins")
    .delete()
    .eq("id", checkinId)
    .eq("source", "weekly_report")
    .eq("member_id", profile.member_id)
    .is("user_id", null)
    .is("claimed_at", null)
    .select("id")
    .maybeSingle();

  if(deleteError || !deleted){
    console.error("delete weekly proxy after fill error:", deleteError);
    return false;
  }

  return true;
}

export async function claimWeeklyProxyCheckin(sb, checkinId, userId){
  const { data: checkin, error: checkinError } = await sb
    .from("checkins")
    .select("*")
    .eq("id", checkinId)
    .single();

  if(checkinError || !checkin){
    console.error("claim proxy checkin find error:", checkinError);
    return false;
  }

  if(checkin.source !== "weekly_report"){
    return false;
  }

  if(checkin.user_id){
    return false;
  }

  const { data: profile, error: profileError } = await sb
    .from("profiles")
    .select("member_id, username")
    .eq("id", userId)
    .single();

  if(profileError || !profile?.member_id){
    console.error("claim proxy profile error:", profileError);
    return false;
  }

  if(profile.member_id !== checkin.member_id){
    console.error("this proxy checkin does not belong to this member");
    return false;
  }

  const { error } = await sb
    .from("checkins")
    .update({
      user_id: userId,
      username: profile.username || checkin.username,
      source: "manual",
      claimed_at: new Date().toISOString()
    })
    .eq("id", checkinId);

  if(error){
    console.error("claim proxy checkin update error:", error);
    return false;
  }

  return true;
}

function normalizeDates(dates){
  if(!Array.isArray(dates)) return [];

  return [...new Set(
    dates
      .map(x => String(x || "").trim())
      .filter(Boolean)
  )].sort();
}

function normalizeMultiplier(value){
  const multiplier = Number(value);
  if(!Number.isFinite(multiplier)) return 1;
  return Math.min(5, Math.max(1, multiplier));
}
