export async function loadCheckins(sb){
  // PostgREST caps unpaginated reads (normally at 1000 rows).
  // Keep a stable order even when multiple checkins share a timestamp.
  const pageSize = 500;
  const rows = [];
  const ids = new Set();
  try{
    for(let offset = 0;; offset += pageSize){
      const { data, error } = await sb
        .from("checkins")
        .select("*, checkin_images(*)")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + pageSize - 1);
      if(error) throw error;
      const page = data || [];
      for(const item of page){
        if(!ids.has(item.id)){ ids.add(item.id); rows.push(item); }
      }
      if(page.length < pageSize) return rows;
    }
  }catch(error){
    console.error("loadCheckins error:", error);
    if(typeof window !== "undefined"){
      const message = "打卡墙读取失败，当前展示的记录可能不完整。请刷新重试。";
      if(window.showToast) window.showToast(message, "读取失败", "error");
      else if(window.alert) window.alert(message);
      if(Array.isArray(window.state?.checkins) && window.state.checkins.length){
        return window.state.checkins;
      }
    }
    return rows;
  }
}

export async function createCheckin(sb, userId, username, note, createdAt, memberId = null){
  const payload = {
    user_id: userId,
    username,
    note
  };

  if(createdAt){
    payload.created_at = createdAt;
  }
  if(memberId){
    payload.member_id = memberId;
  }

  const { data, error } = await sb
    .from("checkins")
    .insert(payload)
    .select()
    .single();

  if(error){
    window.showToast?.("打卡失败：" + error.message, "提交失败", "error");
    return null;
  }

  return data;
}

export async function addCheckinImage(sb, checkinId, userId, imageUrl, storagePath, tags, options = {}){
  const basePayload = {
    checkin_id: checkinId,
    user_id: userId,
    image_url: imageUrl,
    storage_path: storagePath,
    tags: tags || []
  };

  const artworkPayload = {
    ...basePayload,
    artwork_id: options.artwork_id || createArtworkId(),
    progress_label: options.progress_label || "作品",
    progress_order: Number.isFinite(Number(options.progress_order))
      ? Number(options.progress_order)
      : 0,
    progress_date: options.progress_date || null,
    is_artwork_cover: options.is_artwork_cover ?? true
  };

  const withArtwork = await insertCheckinImage(sb, artworkPayload);

  if(!withArtwork.error){
    return withArtwork.data;
  }

  // 兼容还没执行 SQL 迁移的线上数据库：如果 artwork 字段不存在，退回旧 payload，避免打卡失败。
  if(isArtworkSchemaMissing(withArtwork.error)){
    console.warn("artwork columns are not ready; falling back to legacy checkin image insert", withArtwork.error);

    const legacy = await insertCheckinImage(sb, basePayload);

    if(legacy.error){
      alert("图片记录写入失败：" + legacy.error.message);
      return null;
    }

    return legacy.data;
  }

  alert("图片记录写入失败：" + withArtwork.error.message);
  return null;
}

async function insertCheckinImage(sb, payload){
  const { data, error } = await sb
    .from("checkin_images")
    .insert(payload)
    .select()
    .single();

  return { data, error };
}

function isArtworkSchemaMissing(error){
  const message = String(error?.message || "").toLowerCase();
  const code = String(error?.code || "");

  return code === "PGRST204"
    || message.includes("artwork_id")
    || message.includes("progress_label")
    || message.includes("progress_order")
    || message.includes("progress_date")
    || message.includes("is_artwork_cover")
    || message.includes("schema cache")
    || message.includes("column") && message.includes("does not exist");
}

function createArtworkId(){
  if(window.crypto?.randomUUID){
    return window.crypto.randomUUID();
  }

  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, char => {
    const random = Math.random() * 16 | 0;
    const value = char === "x" ? random : (random & 0x3 | 0x8);
    return value.toString(16);
  });
}

export async function updateCheckinNote(sb, checkinId, note){
  const { error } = await sb.from("checkins").update({ note }).eq("id", checkinId);
  if(error){ alert("保存失败：" + error.message); return false; }
  return true;
}

export async function updateCheckinDate(sb, checkinId, createdAt){
  const { error } = await sb
    .from("checkins")
    .update({ created_at: createdAt })
    .eq("id", checkinId);

  if(error){
    window.showToast?.("日期保存失败：" + error.message, "保存失败", "error");
    return false;
  }

  return true;
}

export async function updateImageTags(sb, imageId, tags){
  const { error } = await sb.from("checkin_images").update({ tags }).eq("id", imageId);
  if(error){ alert("标签保存失败：" + error.message); return false; }
  return true;
}

export async function deleteCheckinWithImages(sb, checkinId, userId){
  const { data: imgs, error: imgErr } = await sb
    .from("checkin_images")
    .select("storage_path")
    .eq("checkin_id", checkinId)
    .eq("user_id", userId);

  if(imgErr){
    alert("读取图片失败：" + imgErr.message);
    return false;
  }

  const paths = (imgs || []).map(x => x.storage_path).filter(Boolean);

  if(paths.length){
    const { error: storageErr } = await sb.storage.from("art").remove(paths);

    if(storageErr){
      alert("图片文件删除失败，本次打卡没有删除。请稍后重试。\n" + storageErr.message);
      return false;
    }
  }

  const { error } = await sb
    .from("checkins")
    .delete()
    .eq("id", checkinId)
    .eq("user_id", userId);

  if(error){
    alert("删除打卡失败：" + error.message);
    return false;
  }

  return true;
}
export async function adminDeleteCheckinWithImages(sb, checkinId){
  const { data: imgs, error: imgErr } = await sb
    .from("checkin_images")
    .select("storage_path")
    .eq("checkin_id", checkinId);

  if(imgErr){
    window.showToast?.("读取图片失败：" + imgErr.message, "删除失败", "error");
    return false;
  }

  const paths = (imgs || []).map(x => x.storage_path).filter(Boolean);

  if(paths.length){
    const { error: storageErr } = await sb.storage.from("art").remove(paths);

    if(storageErr){
      window.showToast?.(
        "图片文件删除失败，数据库记录没有删除。\n" + storageErr.message,
        "删除失败",
        "error"
      );
      return false;
    }
  }

  const { error } = await sb.rpc("admin_delete_checkin_db", {
    target_checkin_id: checkinId
  });

  if(error){
    window.showToast?.("数据库记录删除失败：" + error.message, "删除失败");
    return false;
  }

  return true;
}

export async function adminPurgeUserData(sb, userId){
  const { data: profile, error: profileErr } = await sb
    .from("profiles")
    .select("avatar_url")
    .eq("id", userId)
    .maybeSingle();

  if(profileErr){
    window.showToast?.("读取用户资料失败：" + profileErr.message, "清理失败", "error");
    return false;
  }

  const { data: imgs, error: imgErr } = await sb
    .from("checkin_images")
    .select("storage_path")
    .eq("user_id", userId);

  if(imgErr){
    window.showToast?.("读取作品图片失败：" + imgErr.message, "清理失败", "error");
    return false;
  }

  const artPaths = (imgs || []).map(x => x.storage_path).filter(Boolean);

  if(artPaths.length){
    const { error: storageErr } = await sb.storage.from("art").remove(artPaths);

    if(storageErr){
      window.showToast?.(
        "作品图片删除失败，数据库记录没有删除。\n" + storageErr.message,
        "清理失败",
        "error"
      );
      return false;
    }
  }

  const avatarPath = getStoragePathFromPublicUrl(profile?.avatar_url, "avatars");

  if(avatarPath){
    const { error: avatarErr } = await sb.storage.from("avatars").remove([avatarPath]);

    if(avatarErr){
      window.showToast?.(
        "头像文件删除失败，数据库记录没有删除。\n" + avatarErr.message,
        "清理失败",
        "error"
      );
      return false;
    }
  }

  const { error: purgeErr } = await sb.rpc("admin_purge_user_db", {
    target_user_id: userId
  });

  if(purgeErr){
    window.showToast?.("数据库清理失败：" + purgeErr.message, "清理失败", "error");
    return false;
  }

  return true;
}

function getStoragePathFromPublicUrl(url, bucket){
  if(!url || !bucket) return "";

  const marker = "/storage/v1/object/public/" + bucket + "/";
  const index = url.indexOf(marker);

  if(index === -1) return "";

  return decodeURIComponent(url.slice(index + marker.length).split("?")[0]);
}

export async function loadProfileCheckins(sb, profile){
  if(!profile) return [];

  const userId = profile.id;
  const memberId = profile.member_id;

  let query = sb
    .from("checkins")
    .select(`
      *,
      checkin_images(*)
    `)
    .order("created_at", { ascending: false });

  if(memberId){
    query = query.or(`user_id.eq.${userId},member_id.eq.${memberId}`);
  }else{
    query = query.eq("user_id", userId);
  }

  const { data, error } = await query;

  if(error){
    console.error("load profile checkins error:", error);
    return [];
  }

  return dedupeCheckins(data || []);
}

function dedupeCheckins(items){
  const map = new Map();

  items.forEach(item => {
    if(!item?.id) return;
    map.set(item.id, item);
  });

  return Array.from(map.values());
}

// 用户领取周报代录打卡
export async function claimProxyCheckin(sb, checkinId, userId){

  const { data: checkin, error: findError } = await sb
    .from("checkins")
    .select("*")
    .eq("id", checkinId)
    .single();


  if(findError || !checkin){
    console.error("claim proxy checkin find error:", findError);
    return false;
  }


  // 已经是自己的正式打卡
  if(checkin.user_id === userId){
    return true;
  }


  // 只能领取自己的 member 代录
  const { data: profile, error: profileError } = await sb
    .from("profiles")
    .select("member_id")
    .eq("id", userId)
    .single();


  if(profileError || !profile?.member_id){
    console.error("no member link");
    return false;
  }


  if(checkin.member_id !== profile.member_id){
    console.error("not your proxy checkin");
    return false;
  }


  const { error } = await sb
    .from("checkins")
    .update({
      user_id: userId,
      source: "manual",
      claimed_at: new Date().toISOString()
    })
    .eq("id", checkinId);


  if(error){
    console.error("claim proxy checkin error:", error);
    return false;
  }


  return true;
}
