/* ================= KaloriTakip ================= */
"use strict";

const STORE_KEY = "kaloritakip-v1";

const DEFAULT_STATE = {
  settings: {
    apiKey: "",
    model: "gpt-4o-mini",
    kcalGoal: 2000,
    proteinGoal: 100,
    carbGoal: 250,
    fatGoal: 70,
    waterGoal: 8,
  },
  days: {},    // "2026-07-13": { meals: [...], water: 0 }
  weights: [], // { date: "2026-07-13", kg: 75.4 }
};

let state = loadState();

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return structuredClone(DEFAULT_STATE);
    const parsed = JSON.parse(raw);
    return {
      ...structuredClone(DEFAULT_STATE),
      ...parsed,
      settings: { ...DEFAULT_STATE.settings, ...(parsed.settings || {}) },
    };
  } catch {
    return structuredClone(DEFAULT_STATE);
  }
}

function saveState() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch (e) {
    toast("Kaydetme hatası: depolama dolu olabilir");
  }
}

/* ---------- Tarih yardımcıları ---------- */
function dateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function todayKey() { return dateKey(); }
function getDay(key = todayKey()) {
  if (!state.days[key]) state.days[key] = { meals: [], water: 0 };
  return state.days[key];
}
function fmtDate(key) {
  const d = new Date(key + "T12:00:00");
  return d.toLocaleDateString("tr-TR", { weekday: "long", day: "numeric", month: "long" });
}
function fmtDateShort(key) {
  const d = new Date(key + "T12:00:00");
  return d.toLocaleDateString("tr-TR", { day: "numeric", month: "short" });
}

/* ---------- Toplamlar ---------- */
function mealTotals(meal) {
  return meal.items.reduce(
    (t, it) => ({
      kcal: t.kcal + (Number(it.kcal) || 0),
      protein: t.protein + (Number(it.protein) || 0),
      carb: t.carb + (Number(it.carb) || 0),
      fat: t.fat + (Number(it.fat) || 0),
    }),
    { kcal: 0, protein: 0, carb: 0, fat: 0 }
  );
}
function dayTotals(day) {
  return (day.meals || []).reduce(
    (t, m) => {
      const mt = mealTotals(m);
      return {
        kcal: t.kcal + mt.kcal, protein: t.protein + mt.protein,
        carb: t.carb + mt.carb, fat: t.fat + mt.fat,
      };
    },
    { kcal: 0, protein: 0, carb: 0, fat: 0 }
  );
}

/* ---------- Seri (streak) ---------- */
function calcStreak() {
  const goal = state.settings.kcalGoal;
  let streak = 0;
  const d = new Date();
  // Bugün henüz bitmedi: bugün hedefi aşmadıysa ve kayıt varsa bugünü say, yoksa dünden başla
  const today = state.days[dateKey(d)];
  if (today && today.meals.length > 0 && dayTotals(today).kcal <= goal) streak++;
  for (let i = 1; i < 365; i++) {
    const prev = new Date(d);
    prev.setDate(d.getDate() - i);
    const day = state.days[dateKey(prev)];
    if (day && day.meals.length > 0 && dayTotals(day).kcal <= goal) streak++;
    else break;
  }
  return streak;
}

/* ================= AI ANALİZ ================= */

const AI_SYSTEM_PROMPT = `Sen deneyimli bir diyetisyensin. Türk mutfağını çok iyi bilirsin.
Sana verilen yemek fotoğrafını veya yemek tarifini analiz et, her besini ve porsiyon miktarını tahmin et.
SADECE geçerli JSON döndür, başka hiçbir şey yazma. Format:
{"mealName":"kısa öğün adı","items":[{"name":"besin adı","amount":"tahmini miktar örn 150 g / 1 adet","kcal":250,"protein":12,"carb":30,"fat":8}],"note":"varsa kısa uyarı/not (opsiyonel)"}
Sayılar tam sayı olsun. Emin olamadığın porsiyon için ortalama değer kullan ve note alanında belirt.`;

async function analyzeWithAI({ imageDataUrl = null, text = null }) {
  const { apiKey, model } = state.settings;
  if (!apiKey) throw new Error("NO_KEY");

  const userContent = [];
  if (text) userContent.push({ type: "text", text: `Şu yemeği analiz et: ${text}` });
  if (imageDataUrl) {
    userContent.push({ type: "text", text: "Bu fotoğraftaki yemekleri analiz et." });
    userContent.push({ type: "image_url", image_url: { url: imageDataUrl, detail: "low" } });
  }

  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      max_tokens: 800,
      messages: [
        { role: "system", content: AI_SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const msg = err?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error("API anahtarı geçersiz. Ayarlar'dan kontrol et.");
    if (res.status === 429) throw new Error("Kota/limit aşıldı: " + msg);
    throw new Error(msg);
  }

  const data = await res.json();
  let content = data.choices?.[0]?.message?.content || "";
  content = content.replace(/```json|```/g, "").trim();
  const jsonStart = content.indexOf("{");
  const jsonEnd = content.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd === -1) throw new Error("AI yanıtı çözümlenemedi.");
  const parsed = JSON.parse(content.slice(jsonStart, jsonEnd + 1));
  if (!Array.isArray(parsed.items)) throw new Error("AI yanıtında besin listesi yok.");
  return parsed;
}

/* ---------- Görsel küçültme ---------- */
function resizeImage(file, maxSize = 1024, thumbSize = 96) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      const full = c.toDataURL("image/jpeg", 0.8);

      const ts = Math.min(1, thumbSize / Math.max(img.width, img.height));
      const tc = document.createElement("canvas");
      tc.width = Math.round(img.width * ts);
      tc.height = Math.round(img.height * ts);
      tc.getContext("2d").drawImage(img, 0, 0, tc.width, tc.height);
      const thumb = tc.toDataURL("image/jpeg", 0.6);

      resolve({ full, thumb });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Görsel okunamadı")); };
    img.src = url;
  });
}

/* ================= UI ================= */

const $ = (id) => document.getElementById(id);

/* ---------- Sekmeler ---------- */
const TAB_TITLES = { today: "Bugün", history: "Geçmiş", settings: "Ayarlar" };
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    $("tab-" + btn.dataset.tab).classList.add("active");
    $("header-title").textContent = TAB_TITLES[btn.dataset.tab];
    if (btn.dataset.tab === "history") renderHistory();
  });
});

/* ---------- Bugün ekranı ---------- */
function renderToday() {
  const s = state.settings;
  const day = getDay();
  const t = dayTotals(day);

  $("header-date").textContent = fmtDate(todayKey());
  $("streak-count").textContent = calcStreak();

  // Halka
  const circumference = 2 * Math.PI * 52;
  const ratio = Math.min(1, t.kcal / s.kcalGoal);
  const ring = $("ring-fg");
  ring.style.strokeDashoffset = circumference * (1 - ratio);
  ring.classList.toggle("over", t.kcal > s.kcalGoal);
  $("ring-kcal").textContent = Math.round(t.kcal);
  $("stat-goal").textContent = s.kcalGoal;
  $("stat-eaten").textContent = Math.round(t.kcal);
  $("stat-left").textContent = Math.max(0, Math.round(s.kcalGoal - t.kcal));

  // Makrolar
  renderMacro("macro-protein", t.protein, s.proteinGoal, "protein");
  renderMacro("macro-carb", t.carb, s.carbGoal, "carb");
  renderMacro("macro-fat", t.fat, s.fatGoal, "fat");

  // Su
  $("water-count").textContent = `${day.water} / ${s.waterGoal} bardak`;
  const wg = $("water-glasses");
  wg.innerHTML = "";
  for (let i = 0; i < s.waterGoal; i++) {
    const b = document.createElement("button");
    b.className = "glass" + (i < day.water ? " full" : "");
    b.textContent = "💧";
    b.addEventListener("click", () => {
      day.water = i < day.water ? i : i + 1;
      saveState();
      renderToday();
    });
    wg.appendChild(b);
  }

  // Öğünler
  const list = $("meal-list");
  list.innerHTML = "";
  $("meal-empty").hidden = day.meals.length > 0;
  day.meals.forEach((meal) => {
    const mt = mealTotals(meal);
    const el = document.createElement("div");
    el.className = "meal-item";
    const thumbHtml = meal.thumb
      ? `<img class="meal-thumb" src="${meal.thumb}" alt="">`
      : `<div class="meal-thumb emoji">🍽️</div>`;
    el.innerHTML = `
      ${thumbHtml}
      <div class="meal-info">
        <div class="meal-name">${escapeHtml(meal.name || "Öğün")}</div>
        <div class="meal-sub">${meal.time || ""} · P ${Math.round(mt.protein)} · K ${Math.round(mt.carb)} · Y ${Math.round(mt.fat)} g</div>
      </div>
      <div class="meal-kcal">${Math.round(mt.kcal)} <small>kcal</small></div>`;
    el.addEventListener("click", () => openMealModal({ existing: meal }));
    list.appendChild(el);
  });
}

function renderMacro(rowId, value, goal, cls) {
  const row = $(rowId);
  const fill = row.querySelector(".macro-fill");
  fill.style.width = Math.min(100, (value / goal) * 100) + "%";
  row.querySelector(".macro-val").textContent = `${Math.round(value)}/${goal} g`;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- Öğün modalı ---------- */
let modalMeal = null; // düzenlenen öğün (yeni ya da mevcut)
let modalIsExisting = false;

function openMealModal({ existing = null, aiResult = null, photo = null, thumb = null } = {}) {
  modalIsExisting = !!existing;
  if (existing) {
    modalMeal = existing;
  } else {
    modalMeal = {
      id: "m" + Date.now(),
      time: new Date().toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" }),
      name: aiResult?.mealName || "",
      thumb: thumb || null,
      items: (aiResult?.items || []).map((it) => ({
        name: it.name || "",
        amount: it.amount || "",
        kcal: Math.round(Number(it.kcal) || 0),
        protein: Math.round(Number(it.protein) || 0),
        carb: Math.round(Number(it.carb) || 0),
        fat: Math.round(Number(it.fat) || 0),
      })),
    };
    if (modalMeal.items.length === 0) {
      modalMeal.items.push({ name: "", amount: "", kcal: 0, protein: 0, carb: 0, fat: 0 });
    }
  }

  $("meal-modal-title").textContent = modalIsExisting ? "Öğünü Düzenle" : "Yeni Öğün";
  $("meal-name").value = modalMeal.name || "";
  $("btn-delete-meal").hidden = !modalIsExisting;

  const photoEl = $("meal-photo-preview");
  const photoSrc = photo || modalMeal.thumb;
  photoEl.hidden = !photoSrc;
  if (photoSrc) photoEl.src = photoSrc;

  const note = $("ai-note");
  note.hidden = !aiResult?.note;
  if (aiResult?.note) note.textContent = "🤖 " + aiResult.note;

  $("ai-status").hidden = true;
  renderItemRows();
  $("meal-modal").hidden = false;
}

function renderItemRows() {
  const wrap = $("item-rows");
  wrap.innerHTML = "";
  modalMeal.items.forEach((it, idx) => {
    const row = document.createElement("div");
    row.className = "item-row";
    row.innerHTML = `
      <div class="cell-main">
        <input type="text" placeholder="Besin adı" value="${escapeHtml(it.name)}" data-f="name">
        <input type="text" placeholder="Miktar (150 g)" value="${escapeHtml(it.amount)}" data-f="amount">
        <div class="macro-inputs">
          <input type="number" placeholder="P" value="${it.protein}" data-f="protein" inputmode="numeric" title="Protein (g)">
          <input type="number" placeholder="K" value="${it.carb}" data-f="carb" inputmode="numeric" title="Karbonhidrat (g)">
          <input type="number" placeholder="Y" value="${it.fat}" data-f="fat" inputmode="numeric" title="Yağ (g)">
        </div>
      </div>
      <input type="number" class="kcal-input" placeholder="kcal" value="${it.kcal}" data-f="kcal" inputmode="numeric">
      <button class="rm" title="Satırı sil">✕</button>`;
    row.querySelectorAll("input").forEach((inp) => {
      inp.addEventListener("input", () => {
        const f = inp.dataset.f;
        it[f] = f === "name" || f === "amount" ? inp.value : Number(inp.value) || 0;
        updateMealTotalLabel();
      });
    });
    row.querySelector(".rm").addEventListener("click", () => {
      modalMeal.items.splice(idx, 1);
      if (modalMeal.items.length === 0) modalMeal.items.push({ name: "", amount: "", kcal: 0, protein: 0, carb: 0, fat: 0 });
      renderItemRows();
    });
    wrap.appendChild(row);
  });
  updateMealTotalLabel();
}

function updateMealTotalLabel() {
  const t = mealTotals(modalMeal);
  $("meal-total").innerHTML =
    `Toplam: <b>${Math.round(t.kcal)} kcal</b> · P ${Math.round(t.protein)} · K ${Math.round(t.carb)} · Y ${Math.round(t.fat)} g`;
}

$("btn-add-item").addEventListener("click", () => {
  modalMeal.items.push({ name: "", amount: "", kcal: 0, protein: 0, carb: 0, fat: 0 });
  renderItemRows();
});

$("btn-save-meal").addEventListener("click", () => {
  modalMeal.name = $("meal-name").value.trim() || "Öğün";
  modalMeal.items = modalMeal.items.filter((it) => it.name.trim() || it.kcal > 0);
  if (modalMeal.items.length === 0) { toast("En az bir besin gir"); return; }
  const day = getDay();
  if (!modalIsExisting) day.meals.push(modalMeal);
  saveState();
  closeMealModal();
  renderToday();
  toast("Öğün kaydedildi ✓");
});

$("btn-delete-meal").addEventListener("click", () => {
  if (!confirm("Bu öğün silinsin mi?")) return;
  const day = getDay();
  day.meals = day.meals.filter((m) => m.id !== modalMeal.id);
  saveState();
  closeMealModal();
  renderToday();
});

function closeMealModal() { $("meal-modal").hidden = true; modalMeal = null; }
$("meal-modal-close").addEventListener("click", closeMealModal);

/* ---------- Fotoğrafla ekleme ---------- */
$("btn-photo").addEventListener("click", () => {
  if (!state.settings.apiKey) { toast("Önce Ayarlar'dan OpenAI API anahtarını gir 🔑"); return; }
  $("photo-input").click();
});

$("photo-input").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;

  let imgs;
  try { imgs = await resizeImage(file); }
  catch { toast("Görsel işlenemedi"); return; }

  // Modalı analiz beklerken aç
  openMealModal({ photo: imgs.full, thumb: imgs.thumb });
  modalMeal.thumb = imgs.thumb;
  showAiStatus("Yapay zeka fotoğrafı analiz ediyor…");

  try {
    const result = await analyzeWithAI({ imageDataUrl: imgs.full });
    if (!modalMeal) return; // kullanıcı modalı kapattı
    applyAiResult(result);
  } catch (err) {
    showAiStatus(aiErrorText(err), true);
  }
});

/* ---------- Tarifle ekleme ---------- */
$("btn-describe").addEventListener("click", () => {
  if (!state.settings.apiKey) { toast("Önce Ayarlar'dan OpenAI API anahtarını gir 🔑"); return; }
  $("describe-text").value = "";
  $("describe-modal").hidden = false;
  setTimeout(() => $("describe-text").focus(), 100);
});
$("describe-close").addEventListener("click", () => { $("describe-modal").hidden = true; });

$("btn-describe-send").addEventListener("click", async () => {
  const text = $("describe-text").value.trim();
  if (!text) { toast("Yemeğini yaz"); return; }
  $("describe-modal").hidden = true;

  openMealModal({});
  showAiStatus("Yapay zeka tarifi analiz ediyor…");
  try {
    const result = await analyzeWithAI({ text });
    if (!modalMeal) return;
    applyAiResult(result);
  } catch (err) {
    showAiStatus(aiErrorText(err), true);
  }
});

function applyAiResult(result) {
  modalMeal.name = result.mealName || modalMeal.name;
  modalMeal.items = (result.items || []).map((it) => ({
    name: String(it.name || ""),
    amount: String(it.amount || ""),
    kcal: Math.round(Number(it.kcal) || 0),
    protein: Math.round(Number(it.protein) || 0),
    carb: Math.round(Number(it.carb) || 0),
    fat: Math.round(Number(it.fat) || 0),
  }));
  if (modalMeal.items.length === 0) modalMeal.items.push({ name: "", amount: "", kcal: 0, protein: 0, carb: 0, fat: 0 });
  $("meal-name").value = modalMeal.name;
  const note = $("ai-note");
  note.hidden = !result.note;
  if (result.note) note.textContent = "🤖 " + result.note;
  $("ai-status").hidden = true;
  renderItemRows();
  toast("Analiz tamam — değerleri kontrol edip kaydet");
}

function showAiStatus(text, isError = false) {
  const el = $("ai-status");
  el.hidden = false;
  el.classList.toggle("error", isError);
  el.innerHTML = isError ? `⚠️ ${escapeHtml(text)}` : `<div class="spinner"></div>${escapeHtml(text)}`;
}

function aiErrorText(err) {
  if (err.message === "NO_KEY") return "API anahtarı yok. Ayarlar sekmesinden gir.";
  if (err.name === "TypeError") return "Bağlantı hatası — internet var mı?";
  return err.message;
}

/* ---------- Manuel ekleme ---------- */
$("btn-manual").addEventListener("click", () => openMealModal({}));

/* ================= GEÇMİŞ ================= */

function renderHistory() {
  renderWeekChart();
  renderWeightChart();
  renderHistoryList();
}

function lastNDays(n) {
  const keys = [];
  const d = new Date();
  for (let i = n - 1; i >= 0; i--) {
    const dd = new Date(d);
    dd.setDate(d.getDate() - i);
    keys.push(dateKey(dd));
  }
  return keys;
}

function renderWeekChart() {
  const goal = state.settings.kcalGoal;
  const keys = lastNDays(7);
  const vals = keys.map((k) => (state.days[k] ? dayTotals(state.days[k]).kcal : 0));
  const max = Math.max(goal * 1.15, ...vals, 1);

  const W = 340, H = 150, pad = 4, bw = 34, gap = (W - 7 * bw) / 8;
  let bars = "";
  keys.forEach((k, i) => {
    const v = vals[i];
    const h = Math.max(2, (v / max) * (H - 30));
    const x = gap + i * (bw + gap);
    const y = H - 20 - h;
    const over = v > goal;
    const color = v === 0 ? "var(--card2)" : over ? "var(--red)" : "var(--accent)";
    bars += `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="6" fill="${color}"/>`;
    if (v > 0) bars += `<text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" font-size="10" fill="var(--muted)">${Math.round(v)}</text>`;
    const label = new Date(k + "T12:00:00").toLocaleDateString("tr-TR", { weekday: "short" });
    bars += `<text x="${x + bw / 2}" y="${H - 5}" text-anchor="middle" font-size="10" fill="var(--muted)">${label}</text>`;
  });
  const goalY = H - 20 - (goal / max) * (H - 30);
  const goalLine = `<line x1="${pad}" y1="${goalY}" x2="${W - pad}" y2="${goalY}" stroke="var(--muted)" stroke-width="1" stroke-dasharray="4 4" opacity="0.6"/>`;

  $("week-chart").innerHTML = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${goalLine}${bars}</svg>`;
}

function renderWeightChart() {
  const weights = [...state.weights].sort((a, b) => a.date.localeCompare(b.date)).slice(-30);
  $("weight-empty").hidden = weights.length > 0;
  if (weights.length === 0) { $("weight-chart").innerHTML = ""; return; }

  const W = 340, H = 130, padX = 30, padY = 18;
  const vals = weights.map((w) => w.kg);
  const min = Math.min(...vals) - 0.5, max = Math.max(...vals) + 0.5;
  const x = (i) => weights.length === 1 ? W / 2 : padX + (i / (weights.length - 1)) * (W - 2 * padX);
  const y = (v) => padY + (1 - (v - min) / (max - min)) * (H - 2 * padY);

  let path = "";
  weights.forEach((w, i) => { path += (i === 0 ? "M" : "L") + x(i).toFixed(1) + " " + y(w.kg).toFixed(1) + " "; });

  let dots = "", labels = "";
  weights.forEach((w, i) => {
    dots += `<circle cx="${x(i).toFixed(1)}" cy="${y(w.kg).toFixed(1)}" r="3.5" fill="var(--blue)"/>`;
    if (i === 0 || i === weights.length - 1) {
      labels += `<text x="${x(i).toFixed(1)}" y="${(y(w.kg) - 8).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="var(--text)">${w.kg}</text>`;
      labels += `<text x="${x(i).toFixed(1)}" y="${H - 2}" text-anchor="middle" font-size="9" fill="var(--muted)">${fmtDateShort(w.date)}</text>`;
    }
  });

  $("weight-chart").innerHTML =
    `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
      <path d="${path}" fill="none" stroke="var(--blue)" stroke-width="2"/>${dots}${labels}
    </svg>`;
}

function renderHistoryList() {
  const goal = state.settings.kcalGoal;
  const keys = Object.keys(state.days)
    .filter((k) => state.days[k].meals.length > 0 || state.days[k].water > 0)
    .sort()
    .reverse()
    .slice(0, 30);
  const wrap = $("history-list");
  if (keys.length === 0) {
    wrap.innerHTML = `<div class="empty-note">Henüz kayıt yok.</div>`;
    return;
  }
  wrap.innerHTML = keys.map((k) => {
    const t = dayTotals(state.days[k]);
    const cls = t.kcal === 0 ? "" : t.kcal <= goal ? "h-ok" : "h-over";
    const mark = t.kcal === 0 ? "" : t.kcal <= goal ? "✓" : "▲";
    return `<div class="history-day">
      <span class="h-date">${fmtDate(k)}</span>
      <span class="${cls}"><b>${Math.round(t.kcal)}</b> kcal ${mark}</span>
    </div>`;
  }).join("");
}

/* ---------- Kilo girişi ---------- */
$("btn-add-weight").addEventListener("click", () => {
  const last = state.weights[state.weights.length - 1];
  $("weight-input").value = last ? last.kg : "";
  $("weight-modal").hidden = false;
});
$("weight-close").addEventListener("click", () => { $("weight-modal").hidden = true; });
$("btn-save-weight").addEventListener("click", () => {
  const kg = Number($("weight-input").value);
  if (!kg || kg < 20 || kg > 400) { toast("Geçerli bir kilo gir"); return; }
  const key = todayKey();
  state.weights = state.weights.filter((w) => w.date !== key);
  state.weights.push({ date: key, kg: Math.round(kg * 10) / 10 });
  state.weights.sort((a, b) => a.date.localeCompare(b.date));
  saveState();
  $("weight-modal").hidden = true;
  renderHistory();
  toast("Kilo kaydedildi ✓");
});

/* ================= AYARLAR ================= */

function renderSettings() {
  const s = state.settings;
  $("set-apikey").value = s.apiKey;
  $("set-model").value = s.model;
  $("set-kcal").value = s.kcalGoal;
  $("set-water").value = s.waterGoal;
  $("set-protein").value = s.proteinGoal;
  $("set-carb").value = s.carbGoal;
  $("set-fat").value = s.fatGoal;
}

[
  ["set-apikey", "apiKey", String],
  ["set-model", "model", String],
  ["set-kcal", "kcalGoal", Number],
  ["set-water", "waterGoal", Number],
  ["set-protein", "proteinGoal", Number],
  ["set-carb", "carbGoal", Number],
  ["set-fat", "fatGoal", Number],
].forEach(([id, key, cast]) => {
  $(id).addEventListener("change", (e) => {
    const v = cast(e.target.value.trim ? e.target.value.trim() : e.target.value);
    if (cast === Number && (!v || v <= 0)) { renderSettings(); return; }
    state.settings[key] = v;
    saveState();
    renderToday();
  });
});

/* ---------- Hedef hesaplama (Mifflin-St Jeor) ---------- */
$("btn-calc-goal").addEventListener("click", () => {
  const last = state.weights[state.weights.length - 1];
  if (last) $("calc-weight").value = last.kg;
  $("calc-result").hidden = true;
  $("btn-calc-apply").hidden = true;
  $("calc-modal").hidden = false;
});
$("calc-close").addEventListener("click", () => { $("calc-modal").hidden = true; });

let calcOutput = null;
$("btn-calc-run").addEventListener("click", () => {
  const sex = $("calc-sex").value;
  const age = Number($("calc-age").value);
  const h = Number($("calc-height").value);
  const w = Number($("calc-weight").value);
  const act = Number($("calc-activity").value);
  const adj = Number($("calc-goal").value);
  if (!age || !h || !w) { toast("Tüm alanları doldur"); return; }

  const bmr = 10 * w + 6.25 * h - 5 * age + (sex === "m" ? 5 : -161);
  const tdee = bmr * act;
  const target = Math.round((tdee + adj) / 10) * 10;

  const protein = Math.round(w * 1.6);
  const fat = Math.round((target * 0.27) / 9);
  const carb = Math.round((target - protein * 4 - fat * 9) / 4);

  calcOutput = { kcalGoal: target, proteinGoal: protein, carbGoal: carb, fatGoal: fat };

  $("calc-result").hidden = false;
  $("calc-result").innerHTML =
    `Bazal metabolizma: ${Math.round(bmr)} kcal<br>` +
    `Günlük harcama (TDEE): ${Math.round(tdee)} kcal<br>` +
    `Önerilen hedef: <b>${target} kcal</b><br>` +
    `Protein ${protein} g · Karbonhidrat ${carb} g · Yağ ${fat} g`;
  $("btn-calc-apply").hidden = false;
});

$("btn-calc-apply").addEventListener("click", () => {
  Object.assign(state.settings, calcOutput);
  saveState();
  renderSettings();
  renderToday();
  $("calc-modal").hidden = true;
  toast("Hedefler güncellendi ✓");
});

/* ---------- Dışa / içe aktarma ---------- */
$("btn-export").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `kaloritakip-yedek-${todayKey()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast("Yedek indirildi — iCloud Drive'a kaydedebilirsin");
});

$("btn-import").addEventListener("click", () => $("import-input").click());
$("import-input").addEventListener("change", (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data.days || !data.settings) throw new Error();
      if (!confirm("Mevcut veriler içe aktarılan yedekle değiştirilecek. Devam?")) return;
      state = {
        ...structuredClone(DEFAULT_STATE),
        ...data,
        settings: { ...DEFAULT_STATE.settings, ...data.settings },
      };
      saveState();
      renderSettings();
      renderToday();
      renderHistory();
      toast("Veriler içe aktarıldı ✓");
    } catch {
      toast("Geçersiz yedek dosyası");
    }
  };
  reader.readAsText(file);
});

/* ---------- Toast ---------- */
let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------- Modal dışına tıklayınca kapat ---------- */
document.querySelectorAll(".modal-overlay").forEach((ov) => {
  ov.addEventListener("click", (e) => { if (e.target === ov) ov.hidden = true; });
});

/* ---------- Gün değişimi (gece yarısı) ---------- */
let currentDay = todayKey();
setInterval(() => {
  if (todayKey() !== currentDay) {
    currentDay = todayKey();
    renderToday();
  }
}, 30000);

/* ---------- Service worker ---------- */
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

/* ---------- Başlat ---------- */
renderSettings();
renderToday();
