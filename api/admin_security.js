function isOwner(profile = window.state?.profile){
  return profile?.admin_role === "owner";
}

export function isDrawclubOwner(profile = window.state?.profile){
  return isOwner(profile);
}

export function isDrawclubAdmin(profile = window.state?.profile){
  if(profile && Object.prototype.hasOwnProperty.call(profile, "admin_role")){
    return profile.admin_role === "admin" || profile.admin_role === "owner";
  }
  return profile?.is_admin === true;
}

function passwordPrompt(actionLabel){
  return new Promise(resolve => {
    const old = document.getElementById("drawclub-owner-password-modal");
    old?.remove();

    const modal = document.createElement("div");
    modal.id = "drawclub-owner-password-modal";
    modal.className = "modal-bg";
    modal.style.zIndex = "10050";
    modal.innerHTML = [
      '<div class="modal-card drawclub-owner-password-card">',
      '<h3>最高权限验证</h3>',
      '<p>执行「' + escapeHtml(actionLabel) + '」需要重新验证当前账号密码。</p>',
      '<form id="drawclub-owner-password-form">',
      '<input id="drawclub-owner-password" type="password" autocomplete="current-password" placeholder="当前管理员密码" required>',
      '<div id="drawclub-owner-password-error" class="auth-error" role="alert"></div>',
      '<div class="drawclub-owner-password-actions">',
      '<button id="drawclub-owner-password-submit" type="submit">验证并继续</button>',
      '<button id="drawclub-owner-password-cancel" class="secondary" type="button">取消</button>',
      '</div></form></div>'
    ].join("");

    const styleId = "drawclub-owner-password-style";
    if(!document.getElementById(styleId)){
      const style = document.createElement("style");
      style.id = styleId;
      style.textContent = [
        ".drawclub-owner-password-card{max-width:420px;width:calc(100% - 32px)}",
        ".drawclub-owner-password-card h3{margin:0 0 10px}",
        ".drawclub-owner-password-card p{line-height:1.6;color:var(--muted,#777)}",
        ".drawclub-owner-password-card input{width:100%;box-sizing:border-box;margin:12px 0;padding:12px;border:1px solid var(--line,#ddd);border-radius:10px}",
        ".drawclub-owner-password-actions{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}",
        ".drawclub-owner-password-actions button{min-height:40px;padding:8px 14px}"
      ].join("");
      document.head.appendChild(style);
    }

    document.body.appendChild(modal);
    const input = modal.querySelector("#drawclub-owner-password");
    const form = modal.querySelector("#drawclub-owner-password-form");
    const error = modal.querySelector("#drawclub-owner-password-error");
    const submit = modal.querySelector("#drawclub-owner-password-submit");
    let settled = false;

    const finish = value => {
      if(settled) return;
      settled = true;
      input.value = "";
      modal.remove();
      resolve(value);
    };

    modal.addEventListener("click", event => {
      if(event.target === modal) finish(null);
    });
    modal.querySelector("#drawclub-owner-password-cancel").onclick = () => finish(null);
    form.onsubmit = event => {
      event.preventDefault();
      const value = input.value;
      if(!value){
        error.textContent = "请输入当前账号密码。";
        return;
      }
      submit.disabled = true;
      submit.textContent = "验证中…";
      finish(value);
    };
    setTimeout(() => input.focus(), 0);
  });
}

function escapeHtml(value){
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export async function requireOwnerPassword(sb, actionLabel = "敏感操作"){
  if(!isOwner()){
    window.showToast?.("只有最高权限管理员可以执行此操作。", "权限不足", "error");
    return false;
  }
  if(!sb){
    window.showToast?.("数据库连接不存在，请刷新后重试。", "验证失败", "error");
    return false;
  }

  const {data: authData, error: authError} = await sb.auth.getUser();
  const currentUser = authData?.user;
  if(authError || !currentUser?.id || !currentUser?.email){
    window.showToast?.("无法读取当前登录账号，请重新登录。", "验证失败", "error");
    return false;
  }

  const password = await passwordPrompt(actionLabel);
  if(password === null) return false;

  try{
    const {data, error} = await sb.auth.signInWithPassword({
      email: currentUser.email,
      password
    });
    if(error || data?.user?.id !== currentUser.id){
      window.showToast?.("密码验证失败，未执行任何操作。", "验证失败", "error");
      return false;
    }
    return true;
  }catch(error){
    window.showToast?.("密码验证失败：" + (error?.message || "请重试"), "验证失败", "error");
    return false;
  }
}
