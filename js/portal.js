// Scouts Bible Study — member portal
// All member data is protected by the database's security rules; this file
// only decides what to show. Everything from the database is inserted as
// plain text (textContent), never as HTML.
(() => {
  const $ = (id) => document.getElementById(id);
  document.getElementById("yr").textContent = new Date().getFullYear();

  const cfg = window.SBS_CONFIG || {};
  if (!window.supabase || !cfg.url || cfg.url.includes("YOUR-PROJECT")) {
    showView("setup");
    return;
  }

  // Accept a pasted URL with extra paths (e.g. ".../rest/v1/") by keeping only the origin.
  let projectUrl = cfg.url;
  try { projectUrl = new URL(cfg.url).origin; } catch { showView("setup"); return; }
  const sb = window.supabase.createClient(projectUrl, cfg.anonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });

  let me = null;          // the signed-in member's row
  let members = [];       // rows visible to this member
  let photoUrls = {};     // avatar_path -> short-lived signed URL
  let addresses = {};     // member id -> home address (admins: everyone; members: only their own)
  // Home address is deliberately not in this list: members can't read that column.
  const MEMBER_COLS = "id,email,full_name,title,organization,phone,avatar_path,role";
  let mats = [];
  let matFilter = "All";
  const CATS = ["Announcements", "Call Recordings", "Event Flyers", "Other"];
  let loginEmail = "";

  // ---------- helpers ----------
  function showView(name) {
    for (const v of ["loading", "setup", "login", "portal"]) $("view-" + v).hidden = v !== name;
    $("hero-sub").textContent = name === "portal" && me
      ? `Welcome${me.full_name ? ", " + me.full_name.split(" ")[0] : ""}.`
      : "Sign in with the email address on file with Scouts Bible Study.";
  }
  function status(id, msg, kind = "") {
    const el = $(id); el.textContent = msg; el.className = "form-status" + (kind ? " " + kind : "");
  }
  function el(tag, attrs = {}, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v;
      else if (k === "text") n.textContent = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids) if (kid != null) n.append(kid);
    return n;
  }
  const initials = (name, email) =>
    ((name || email || "?").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("") || "?").toUpperCase();
  // "2026-12-21" -> "Mon, Dec 21, 2026" (read as a calendar day, no time zone shift)
  const fmtDay = (d) => { const [y, mo, da] = d.split("-").map(Number); return new Date(y, mo - 1, da).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" }); };
  const fmtDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  async function functionError(error) {
    try { const b = await error.context.json(); return b.error || "Something went wrong"; }
    catch { return "Something went wrong"; }
  }
  function busy(btn, on, label) {
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || "Working…"; btn.disabled = true; }
    else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
  }

  // ---------- sign in ----------
  $("email-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("login-email").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return status("login-status", "Enter a valid email address.", "err");
    loginEmail = email;
    await sendCode(e.submitter || e.target.querySelector("button"));
  });

  async function sendCode(btn) {
    status("login-status", "");
    busy(btn, true, "Sending…");
    const { error } = await sb.auth.signInWithOtp({ email: loginEmail, options: { shouldCreateUser: false } });
    busy(btn, false);
    if (error && (error.status === 429 || /rate|too many/i.test(error.message))) {
      return status("login-status", "Too many attempts. Please wait a few minutes and try again.", "err");
    }
    // "Not a member" comes back as a 4xx sign-up error; treat that like success so
    // the form never reveals who is a member. Anything else is a real problem.
    const notMember = error && (error.code === "otp_disabled" || /signups? not allowed/i.test(error.message || ""));
    if (error && !notMember) {
      console.error("Sign-in code error:", error);
      return status("login-status", "We couldn't send a code right now. Please try again in a few minutes, or contact a Scouts Bible Study leader.", "err");
    }
    // Same message whether or not the email is a member, so the form
    // can't be used to discover who belongs to the group.
    $("email-form").hidden = true;
    $("code-form").hidden = false;
    $("code-sent-msg").textContent = `If ${loginEmail} is on our member list, we just emailed it a sign-in code. It expires soon, so use it right away.`;
    $("login-code").value = "";
    $("login-code").focus();
  }

  $("code-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = $("login-code").value.replace(/\D/g, "");
    if (token.length < 6) return status("login-status", "Enter the code from your email.", "err");
    const btn = e.submitter || e.target.querySelector("button[type=submit]");
    busy(btn, true, "Signing in…");
    const { error } = await sb.auth.verifyOtp({ email: loginEmail, token, type: "email" });
    busy(btn, false);
    if (error) return status("login-status", "That code didn't work or has expired. Request a new one.", "err");
    status("login-status", "");
  });

  $("resend-code").addEventListener("click", (e) => sendCode(e.currentTarget));
  $("change-email").addEventListener("click", () => {
    $("code-form").hidden = true; $("email-form").hidden = false; status("login-status", ""); $("login-email").focus();
  });
  $("sign-out").addEventListener("click", async () => { await sb.auth.signOut(); });

  // ---------- session ----------
  let entering = false;
  async function enter() {
    if (entering) return; entering = true;
    try {
      const { data: { user } } = await sb.auth.getUser();
      if (!user) { me = null; return showView("login"); }
      const { data: row } = await sb.from("members").select(MEMBER_COLS).eq("id", user.id).maybeSingle();
      if (!row) {
        await sb.auth.signOut();
        showView("login");
        return status("login-status", "This account isn't active. Contact a Scouts Bible Study leader for access.", "err");
      }
      me = row;
      document.querySelectorAll(".admin-only").forEach((n) => (n.hidden = me.role !== "admin"));
      showView("portal");
      selectTab(location.hash.replace("#", "") || "directory");
      await Promise.all([loadMembers(), loadMaterials()]);
      fillProfile();
    } finally { entering = false; }
  }

  sb.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || !session) {
      me = null; members = []; mats = []; photoUrls = {}; addresses = {};
      $("code-form").hidden = true; $("email-form").hidden = false;
      showView("login");
    } else if (event === "SIGNED_IN" || event === "INITIAL_SESSION") {
      setTimeout(enter, 0); // run outside the auth callback
    }
  });

  // ---------- tabs ----------
  const TABS = ["directory", "materials", "profile", "admin"];
  function selectTab(name) {
    if (!TABS.includes(name) || (name === "admin" && me?.role !== "admin")) name = "directory";
    document.querySelectorAll(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.tab === name)));
    TABS.forEach((t) => ($("panel-" + t).hidden = t !== name));
    history.replaceState(null, "", "#" + name);
  }
  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => selectTab(t.dataset.tab)));

  // ---------- directory ----------
  async function loadMembers() {
    const { data, error } = await sb.from("members")
      .select(MEMBER_COLS)
      .order("full_name");
    if (error) return;
    members = data || [];
    const { data: addr } = await sb.rpc("member_addresses");
    addresses = Object.fromEntries((addr || []).map((a) => [a.id, a.address]));
    const paths = members.map((m) => m.avatar_path).filter((p) => p && !photoUrls[p]);
    if (paths.length) {
      const { data: signed } = await sb.storage.from("avatars").createSignedUrls(paths, 3600);
      for (const s of signed || []) if (s.signedUrl) photoUrls[s.path] = s.signedUrl;
    }
    const mine = members.find((m) => m.id === me?.id);
    if (mine) me.avatar_path = mine.avatar_path;
    renderDirectory(); renderAdmin(); renderMyPhoto();
  }

  function renderDirectory() {
    const q = $("dir-search").value.trim().toLowerCase();
    const list = members.filter((m) => isComplete(m) &&
      (!q || [m.full_name, m.title, m.organization, m.email, me?.role === "admin" ? addresses[m.id] : ""].join(" ").toLowerCase().includes(q)));
    $("dir-nudge").hidden = !me || isComplete(me);
    $("dir-list").replaceChildren(...list.map((m) => el("article", { class: "dir-card" },
      avatarEl(m),
      el("div", { class: "dir-info" },
        el("h3", { text: m.full_name || m.email }),
        (m.title || m.organization) ? el("p", { class: "dir-role", text: [m.title, m.organization].filter(Boolean).join(" · ") }) : null,
        el("a", { href: "mailto:" + m.email, text: m.email }),
        m.phone ? el("a", { href: "tel:" + m.phone.replace(/[^\d+]/g, ""), text: m.phone }) : null,
        me?.role === "admin" && addresses[m.id] ? el("p", { class: "dir-address", title: "Only admins can see addresses", text: addresses[m.id] }) : null,
      ),
    )));
    $("dir-empty").hidden = list.length > 0;
  }
  $("dir-search").addEventListener("input", renderDirectory);
  $("nudge-btn").addEventListener("click", () => selectTab("profile"));
  function avatarEl(m, extra = "") {
    const url = m.avatar_path && photoUrls[m.avatar_path];
    const box = el("div", { class: "avatar" + extra, "aria-hidden": "true" });
    if (url) box.append(el("img", { src: url, alt: "", loading: "lazy" }));
    else box.textContent = initials(m.full_name, m.email);
    return box;
  }
  function isComplete(m) { return ["full_name", "phone", "title", "organization"].every((k) => m[k] && m[k].trim()) && !!m.avatar_path; }

  // ---------- materials ----------
  async function loadMaterials() {
    const { data, error } = await sb.from("materials").select("*").order("created_at", { ascending: false });
    if (error) return;
    mats = data || [];
    renderMaterials();
  }

  const safeHttps = (u) => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : null; } catch { return null; } };
  const KIND_LABEL = { file: "File", link: "Link", note: "Announcement" };

  // Recordings are dated by the call, event flyers by the day of the event.
  const DATED = { "Call Recordings": "call", "Event Flyers": "event" };
  const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

  function orderCategory(cat, items) {
    const posted = (a, b) => String(b.created_at).localeCompare(String(a.created_at));
    const dated = items.filter((m) => m.event_date), undated = items.filter((m) => !m.event_date).sort(posted);
    if (cat === "Call Recordings") {
      // Newest call first, with year headings once there's more than one year.
      const list = dated.sort((a, b) => b.event_date.localeCompare(a.event_date) || posted(a, b));
      const multiYear = new Set(list.map((m) => m.event_date.slice(0, 4))).size > 1;
      const out = [];
      list.forEach((m, i) => {
        const yr = m.event_date.slice(0, 4);
        if (multiYear && (i === 0 || list[i - 1].event_date.slice(0, 4) !== yr)) out.push({ head: yr });
        out.push({ m });
      });
      return [...out, ...undated.map((m) => ({ m }))];
    }
    if (cat === "Event Flyers") {
      // Upcoming events soonest first, then past events (most recent first).
      const today = todayStr();
      const up = dated.filter((m) => m.event_date >= today).sort((a, b) => a.event_date.localeCompare(b.event_date));
      const past = dated.filter((m) => m.event_date < today).sort((a, b) => b.event_date.localeCompare(a.event_date));
      return [...up.map((m) => ({ m })), ...undated.map((m) => ({ m })),
        ...(past.length ? [{ head: "Past events" }] : []), ...past.map((m) => ({ m, past: true }))];
    }
    return items.slice().sort(posted).map((m) => ({ m }));
  }

  function dateText(m, past) {
    if (m.event_date && DATED[m.category] === "call") return fmtDay(m.event_date);
    if (m.event_date && DATED[m.category] === "event") return (past ? "" : "Happening ") + fmtDay(m.event_date);
    return "Posted " + fmtDate(m.created_at);
  }

  function renderMaterials() {
    const shown = mats.filter((m) => matFilter === "All" || m.category === matFilter);
    const cats = CATS.filter((c) => shown.some((m) => m.category === c));
    $("mat-list").replaceChildren(...cats.map((cat) => el("div", { class: "doc-group" },
      el("h3", { class: "doc-cat", text: cat }),
      ...orderCategory(cat, shown.filter((m) => m.category === cat)).map(({ m, head, past }) => {
        if (head) return el("h4", { class: "doc-year", text: head });
        const link = m.kind === "link" ? safeHttps(m.url) : null;
        return el("div", { class: "doc-row" + (m.kind === "note" ? " is-note" : "") + (past ? " is-past" : "") },
          el("div", { class: "doc-info" },
            el("strong", { text: m.title }),
            m.body ? el("p", { class: m.kind === "note" ? "note-body" : "", text: m.body }) : null,
            el("span", { class: "muted small", text: [dateText(m, past), m.kind === "file" ? m.file_name : KIND_LABEL[m.kind]].join(" · ") }),
          ),
          el("div", { class: "doc-actions" },
            m.kind === "file" ? el("button", { class: "btn btn-navy btn-sm", type: "button", text: "Open", onclick: (e) => openFile(m, e.currentTarget) }) : null,
            link ? el("a", { class: "btn btn-navy btn-sm", href: link, target: "_blank", rel: "noopener noreferrer",
              text: m.category === "Call Recordings" ? "Watch" : "Open link" }) : null,
            me?.role === "admin" ? el("button", { class: "link-btn danger", type: "button", text: "Delete", onclick: () => deleteMaterial(m) }) : null,
          ),
        );
      }),
    )));
    $("mat-empty").hidden = shown.length > 0;
  }

  $("mat-filter").addEventListener("click", (e) => {
    const b = e.target.closest(".chip"); if (!b) return;
    matFilter = b.dataset.cat;
    $("mat-filter").querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c === b)));
    renderMaterials();
  });

  async function openFile(m, btn) {
    // Open the tab first (pop-up blockers), then point it at a 60-second link.
    const win = window.open("", "_blank");
    busy(btn, true, "Opening…");
    const { data, error } = await sb.storage.from("materials").createSignedUrl(m.file_path, 60);
    busy(btn, false);
    if (error || !data?.signedUrl) { win?.close(); return alert("Couldn't open that file. Please try again."); }
    if (win) { win.opener = null; win.location.href = data.signedUrl; } else location.href = data.signedUrl;
  }

  async function deleteMaterial(m) {
    if (!confirm(`Delete "${m.title}" for everyone? This can't be undone.`)) return;
    const { error } = await sb.from("materials").delete().eq("id", m.id);
    if (error) return alert("Couldn't delete that item.");
    if (m.kind === "file") await sb.storage.from("materials").remove([m.file_path]);
    await loadMaterials();
  }

  // Post form: show the right field for the type of post
  const DEFAULT_CAT = { note: "Announcements", link: "Call Recordings", file: "Event Flyers" };
  function syncPostForm() {
    const kind = $("post-kind").value;
    $("post-url-wrap").hidden = kind !== "link";
    $("post-file-wrap").hidden = kind !== "file";
    const dated = DATED[$("post-category").value];
    $("post-date-wrap").hidden = !dated;
    $("post-date-label").textContent = dated === "call" ? "Date of the call *" : "Date of the event *";
    $("post-body-wrap").firstChild.textContent = kind === "note" ? "Message * " : "Description (optional) ";
  }
  $("post-category").addEventListener("change", syncPostForm);
  $("post-kind").addEventListener("change", () => { $("post-category").value = DEFAULT_CAT[$("post-kind").value]; syncPostForm(); });
  syncPostForm();

  $("post-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const kind = $("post-kind").value;
    const title = $("post-title").value.trim();
    const body = $("post-body").value.trim();
    const row = { kind, title, body, category: $("post-category").value, uploaded_by: me.id };
    if (!title) return status("post-status", "Add a title.", "err");
    const dated = DATED[row.category];
    if (dated) {
      const day = $("post-date").value;
      if (!day) return status("post-status", `Add the date of the ${dated}.`, "err");
      row.event_date = day;
    }
    if (kind === "note" && !body) return status("post-status", "Write the announcement.", "err");
    if (kind === "link") {
      row.url = safeHttps($("post-url").value.trim());
      if (!row.url) return status("post-status", "Paste a full link that starts with https://", "err");
    }
    const btn = e.submitter || e.target.querySelector("button[type=submit]");
    let path = null;
    if (kind === "file") {
      const file = $("post-file").files[0];
      if (!file) return status("post-status", "Choose a file.", "err");
      if (file.size > 25 * 1024 * 1024) return status("post-status", "That file is over 25 MB. For recordings, post a link instead.", "err");
      busy(btn, true, "Uploading…");
      path = `${crypto.randomUUID()}/${file.name.replace(/[^\w.\-]+/g, "_").slice(-100)}`;
      const up = await sb.storage.from("materials").upload(path, file, { contentType: file.type || undefined });
      if (up.error) { busy(btn, false); return status("post-status", "Upload failed. Please try again.", "err"); }
      row.file_path = path; row.file_name = file.name;
    } else busy(btn, true, "Posting…");
    const ins = await sb.from("materials").insert(row);
    busy(btn, false);
    if (ins.error) {
      if (path) await sb.storage.from("materials").remove([path]);
      return status("post-status", "Couldn't post that. Please try again.", "err");
    }
    const keepKind = kind;
    e.target.reset(); $("post-kind").value = keepKind; $("post-category").value = DEFAULT_CAT[keepKind]; syncPostForm();
    status("post-status", "Posted.", "ok");
    await loadMaterials();
  });

  // ---------- profile ----------
  function fillProfile() {
    $("profile-email").textContent = me.email;
    $("pf-name").value = me.full_name || "";
    $("pf-phone").value = me.phone || "";
    $("pf-title").value = me.title || "";
    $("pf-org").value = me.organization || "";
    $("pf-address").value = addresses[me.id] || "";
  }

  $("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const changes = {
      full_name: $("pf-name").value.trim(), phone: $("pf-phone").value.trim(),
      title: $("pf-title").value.trim(), organization: $("pf-org").value.trim(),
      address: $("pf-address").value.trim(),
    };
    if (!changes.full_name || !changes.phone || !changes.title || !changes.organization || !changes.address) return status("profile-status", "Please fill in every field.", "err");
    if (!me.avatar_path) return status("profile-status", "Please upload a headshot.", "err");
    const btn = e.submitter || e.target.querySelector("button");
    busy(btn, true, "Saving…");
    const { error } = await sb.from("members").update(changes).eq("id", me.id);
    busy(btn, false);
    if (error) return status("profile-status", "Couldn't save your profile.", "err");
    addresses[me.id] = changes.address;
    delete changes.address;
    Object.assign(me, changes);
    status("profile-status", "Saved. You're in the member directory.", "ok");
    showView("portal");
    await loadMembers();
  });

  // ---------- headshot ----------
  function renderMyPhoto() {
    if (!me) return;
    $("pf-avatar").replaceWith(Object.assign(avatarEl(me, " avatar-lg"), { id: "pf-avatar" }));
    $("pf-photo-remove").hidden = !me.avatar_path;
  }

  // Crop to a centered square and shrink to 400x400 JPEG. This also strips
  // hidden photo data (like GPS location) before anything is uploaded.
  async function squareJpeg(file) {
    const bmp = await createImageBitmap(file);
    const side = Math.min(bmp.width, bmp.height), size = 400;
    const c = Object.assign(document.createElement("canvas"), { width: size, height: size });
    c.getContext("2d").drawImage(bmp, (bmp.width - side) / 2, (bmp.height - side) / 2, side, side, 0, 0, size, size);
    return await new Promise((res) => c.toBlob(res, "image/jpeg", 0.86));
  }

  $("pf-photo").addEventListener("change", async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file) return;
    status("photo-status", "Uploading…");
    let blob;
    try { blob = await squareJpeg(file); } catch { return status("photo-status", "That image couldn't be read. Try a JPG or PNG.", "err"); }
    const old = me.avatar_path;
    const path = `${me.id}/${Date.now()}.jpg`;
    const up = await sb.storage.from("avatars").upload(path, blob, { contentType: "image/jpeg" });
    if (up.error) return status("photo-status", "Upload failed. Please try again.", "err");
    const { error } = await sb.from("members").update({ avatar_path: path }).eq("id", me.id);
    if (error) { await sb.storage.from("avatars").remove([path]); return status("photo-status", "Couldn't save your photo.", "err"); }
    if (old) await sb.storage.from("avatars").remove([old]);
    me.avatar_path = path;
    status("photo-status", "Photo updated.", "ok");
    await loadMembers();
  });

  $("pf-photo-remove").addEventListener("click", async () => {
    if (!me.avatar_path || !confirm("Remove your headshot?")) return;
    const old = me.avatar_path;
    const { error } = await sb.from("members").update({ avatar_path: null }).eq("id", me.id);
    if (error) return status("photo-status", "Couldn't remove your photo.", "err");
    await sb.storage.from("avatars").remove([old]);
    me.avatar_path = null;
    status("photo-status", "Photo removed.", "ok");
    await loadMembers();
  });

  // ---------- admin ----------
  function renderAdmin() {
    if (me?.role !== "admin") return;
    const q = $("admin-search").value.trim().toLowerCase();
    const list = members.filter((m) => !q || [m.full_name, m.email, m.organization].join(" ").toLowerCase().includes(q));
    $("member-count").textContent = `Members (${members.length})`;
    $("admin-rows").replaceChildren(...list.map((m) => el("tr", {},
      el("td", {}, el("span", { text: m.full_name || "—" }), isComplete(m) ? null : el("span", { class: "tag", text: "Profile incomplete" })),
      el("td", { text: m.email }),
      el("td", {}, el("span", { class: "tag" + (m.role === "admin" ? " tag-admin" : ""), text: m.role === "admin" ? "Admin" : "Member" })),
      el("td", { class: "row-actions" },
        m.id === me.id ? el("span", { class: "muted small", text: "You" }) : el("span", {},
          el("button", { class: "link-btn", type: "button", text: m.role === "admin" ? "Make member" : "Make admin",
            onclick: () => adminAction({ action: "set_role", id: m.id, role: m.role === "admin" ? "member" : "admin" },
              `${m.role === "admin" ? "Remove admin access from" : "Give admin access to"} ${m.full_name || m.email}?`) }),
          el("button", { class: "link-btn danger", type: "button", text: "Remove",
            onclick: () => adminAction({ action: "remove", id: m.id },
              `Remove ${m.full_name || m.email} from the portal? They'll lose access immediately.`) }),
        ),
      ),
    )));
  }
  $("admin-search").addEventListener("input", renderAdmin);

  async function adminAction(body, question) {
    if (question && !confirm(question)) return;
    status("admin-status", "Working…");
    const { error } = await sb.functions.invoke("admin-members", { body });
    if (error) return status("admin-status", await functionError(error), "err");
    status("admin-status", "Done.", "ok");
    await loadMembers();
  }

  $("add-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("add-email").value.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return status("add-status", "Enter a valid email address.", "err");
    const btn = e.submitter || e.target.querySelector("button");
    busy(btn, true, "Adding…");
    const { error } = await sb.functions.invoke("admin-members", { body: {
      action: "add", email, full_name: $("add-name").value.trim(),
      title: $("add-title").value.trim(), organization: $("add-org").value.trim(),
    } });
    busy(btn, false);
    if (error) return status("add-status", await functionError(error), "err");
    e.target.reset();
    status("add-status", `Added ${email}. Let them know they can sign in now.`, "ok");
    await loadMembers();
  });
})();
