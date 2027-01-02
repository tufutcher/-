import { state, setState, subscribe } from "./state.js";
import { initSupabase } from "../api/supabase.js";
import { getCurrentUser } from "../api/auth.js";
import { loadCheckins, loadProfileCheckins } from "../api/checkin.js";
import { renderWall, bindWallEvents } from "../modules/wall.js";
import { renderProfile } from "../modules/profile.js";
import { openCheckinModal } from "../modules/checkin_modal.js";
import { openAuthModal } from "../modules/auth_modal.js";
import { showToast, showConfettiSuccess, showConfirm } from "../modules/feedback.js";
import "../modules/artwork_detail.js";
import "../modules/profile_modes.js";
import "../modules/edit_artwork_meta.js";
import "../modules/artwork_merge_manager.js";
import "../modules/weekly_export_fix.js";
import "../modules/weekly_editor_helper.js";

const sb = initSupabase();
window.__sb = sb;
window.setState = setState;
window.state = state;
window.showToast = showToast;
window.showConfettiSuccess = showConfettiSuccess;
window.showConfirm = showConfirm;

window.switchView = (view) => {
  setState({ view });
};

async function loadProfile(userId){
  const { data, error } = await sb
    .from("profiles")
    .select("*")
    .eq("id", userId)
    .single();

  if(error){
    console.error("loadProfile error:", error);
    return null;
  }

  return data || null;
}

async function loadProfiles(){
  let result = await sb
    .from("profiles")
    .select("id, username, avatar_url, member_id, is_admin, admin_role");

  // Keep the existing app usable during a staged deployment before the role migration runs.
  if(result.error && /admin_role|column|schema cache/i.test(result.error.message || "")){
    result = await sb.from("profiles").select("id, username, avatar_url, member_id, is_admin");
  }

  if(result.error){
    console.error("loadProfiles error:", result.error);
    return [];
  }

  return result.data || [];
}

async function loadProfileData(profile){
  if(!profile){
    return [];
  }

  return await loadProfileCheckins(sb, profile);
}

// Identity changes may modify the current user's profile, check-in ownership and wall grouping.
window.refreshDrawclubIdentity=async()=>{
  const current=await getCurrentUser(sb);
  const profile=current?await loadProfile(current.id):null;
  if(current&&!profile)throw new Error("个人资料刷新失败");
  const [profiles,checkins,profileCheckins]=await Promise.all([loadProfiles(),loadCheckins(sb),loadProfileData(profile)]);
  window.__user=profile?current:null;
  setState({user:profile?current:null,profile,profiles,checkins,profileCheckins});
};

// 渲染函数（唯一入口）
function render(){
  const app = document.getElementById("app");

  if(state.view === "wall"){
    app.innerHTML = renderWall(state.checkins, state.profiles || []);
    bindWallEvents();
  }

  if(state.view === "me"){
    if(!state.user){
      app.innerHTML = renderWall(state.checkins, state.profiles || []);
      bindWallEvents();

      openAuthModal(sb, async (user) => {
        const profile = await loadProfile(user.id);
        if(!profile){showToast("账号资料读取失败，请重新登录。","未完成","error");return}
        window.__user = user;
        const profiles = await loadProfiles();

    const profileCheckins = await loadProfileData(profile);
    
    setState({
      user,
      profile,
      profiles,
      profileCheckins,
      view: "me",
      viewUserId: null
    });
  });
      
  } else {
    app.innerHTML = renderProfile(state, {
      userId: state.user.id,
      readonly: false
    });
  }
}
  
  if(state.view === "user"){
    if(!state.viewUserId){
      setState({ view: "wall" });
      return;
    }

    app.innerHTML = renderProfile(state, {
      userId: state.viewUserId,
      readonly: true
    });
  }

  renderFab();
}

// 浮动按钮
function renderFab(){
  let nav = document.getElementById("bottom-nav");

  if(!nav){
    nav = document.createElement("div");
    nav.id = "bottom-nav";
    nav.innerHTML = `
      <button id="nav-wall" class="nav-btn" aria-label="打卡墙">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="4" y="4" width="7" height="7" rx="2"></rect>
          <rect x="13" y="4" width="7" height="7" rx="2"></rect>
          <rect x="4" y="13" width="7" height="7" rx="2"></rect>
          <rect x="13" y="13" width="7" height="7" rx="2"></rect>
        </svg>
      </button>
    
      <button id="fab-add" aria-label="新增打卡">＋</button>
    
      <button id="nav-me" class="nav-btn" aria-label="我的主页">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="8" r="4"></circle>
          <path d="M4.5 20c1.4-4 4-6 7.5-6s6.1 2 7.5 6"></path>
        </svg>
      </button>
    `;
    document.body.appendChild(nav);
  }

  const wallBtn = nav.querySelector("#nav-wall");
  const meBtn = nav.querySelector("#nav-me");
  const addBtn = nav.querySelector("#fab-add");

  wallBtn.classList.toggle("on", state.view === "wall");
  meBtn.classList.toggle("on", state.view === "me");

  wallBtn.onclick = () => setState({ view: "wall", viewUserId: null });
  meBtn.onclick = async () => {
    const profileCheckins = await loadProfileData(state.profile);
    setState({
      profileCheckins,
      view: "me",
      viewUserId: null
    });
  };

  addBtn.onclick = () => {
    if(state.user){
      openCheckinModal();
    } else {
      openAuthModal(sb, async (user) => {
        const profile = await loadProfile(user.id);
        if(!profile){showToast("账号资料读取失败，请重新登录。","未完成","error");return}
        window.__user = user;
        const profiles = await loadProfiles();

        const profileCheckins = await loadProfileData(profile);
        
        setState({
          user,
          profile,
          profiles,
          profileCheckins
        });
        
        openCheckinModal();
      });
    }
  };
}

// 初始化
async function start(){
  const user = await getCurrentUser(sb);

  let profile = null;
  if(user){
    profile = await loadProfile(user.id);
  }

  const checkins = await loadCheckins(sb);
  const profiles = await loadProfiles();
  const profileCheckins = profile ? await loadProfileData(profile) : [];

  window.__user = profile ? user : null;

  setState({
    user: profile ? user : null,
    profile,
    checkins,
    profiles,
    profileCheckins
  });
}

// 自动刷新绑定
subscribe(render);

start();