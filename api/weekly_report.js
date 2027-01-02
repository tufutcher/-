import { requireOwnerPassword } from "./admin_security.js";
import { uploadImage } from "./storage.js";
import { DEFAULT_CHALLENGE_XP, normalizeChallengeXp } from "../modules/xp_rules.js";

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

export async function deleteWeeklyReport(sb, reportId){
  if(!await requireOwnerPassword(sb,"删除整份周报")) return null;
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

function normalizeMultiplier(value){
  const multiplier = Number(value);
  if(!Number.isFinite(multiplier)) return 1;
  return Math.min(5, Math.max(1, multiplier));
}
