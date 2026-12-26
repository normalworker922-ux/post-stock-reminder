"use strict";
/* 投稿ストック＆再投稿リマインダー
   静的サイト・localStorage保存のみ。自動投稿・API連携・通知なし。
   再投稿は最大3回、間隔は7日以上、1行目の言い換え必須。 */

var STORAGE_KEY = "repost-reminder:v1";
var MAX_REPOST = 3;
var INTERVALS = [7, 14, 30];
var PLATFORMS = { x: "X", threads: "Threads", note: "note告知", other: "その他" };

var TEMPLATES = [
  { label: "結論先出し", first: "結論から言うと、" },
  { label: "失敗談", first: "これで失敗して分かったことがあります。" },
  { label: "数字で語る", first: "実際にやってみた数字を出します。" },
  { label: "場面から入る", first: "仕事で疲れた日に試したことです。" },
  { label: "質問で入る", first: "同じところで困っていませんか？" },
  { label: "比較で語る", first: "2つ試して、結局楽だったのはこちらでした。" }
];

/* ---------- 純関数（Nodeでテスト可能） ---------- */

function pad2(n) { return String(n).padStart(2, "0"); }

function toDateStr(d) {
  return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
}

function parseDateStr(s) {
  if (typeof s !== "string") return null;
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (toDateStr(d) !== s) return null;
  return d;
}

function addDays(dateStr, days) {
  var d = parseDateStr(dateStr);
  if (!d) return "";
  d.setDate(d.getDate() + days);
  return toDateStr(d);
}

/* b - a（日数）。不正なら null */
function diffDays(a, b) {
  var da = parseDateStr(a), db = parseDateStr(b);
  if (!da || !db) return null;
  return Math.round((db - da) / 86400000);
}

function clampInterval(v) {
  var n = Number(v);
  return INTERVALS.indexOf(n) >= 0 ? n : 7;
}

function clampCount(v) {
  var n = Math.floor(Number(v));
  if (!isFinite(n) || n < 0) return 0;
  return Math.min(n, MAX_REPOST);
}

function firstLine(text) {
  return String(text || "").split(/\r?\n/)[0].trim();
}

/* 1行目だけ型に差し替え、2行目以降は残す */
function replaceFirstLine(text, newFirst) {
  var lines = String(text || "").split(/\r?\n/);
  lines[0] = newFirst;
  return lines.join("\n");
}

/* 言い換えチェック: 空でない／1行目が元と違う */
function checkRewrite(original, rewritten) {
  var r = String(rewritten || "").trim();
  if (!r) return { ok: false, reason: "言い換え後の文が空です。" };
  if (firstLine(r) === firstLine(original)) {
    return { ok: false, reason: "1行目が元の文と同じです。型を選ぶか、自分の言葉で書き直してください。" };
  }
  return { ok: true, reason: "" };
}

/* 状態: archived / due（期限到来） / week（7日以内） / later */
function statusOf(item, todayStr) {
  if (item.archived || clampCount(item.repostCount) >= MAX_REPOST) return "archived";
  var diff = diffDays(todayStr, item.nextDate);
  if (diff === null) return "later";
  if (diff <= 0) return "due";
  if (diff <= 7) return "week";
  return "later";
}

function dueLabel(item, todayStr) {
  var st = statusOf(item, todayStr);
  if (st === "archived") return "完了（再投稿 " + clampCount(item.repostCount) + "/" + MAX_REPOST + "回）";
  var diff = diffDays(todayStr, item.nextDate);
  if (diff === null) return "次回予定：未設定";
  if (diff < 0) return "期限を" + (-diff) + "日過ぎています（" + item.nextDate + "）";
  if (diff === 0) return "今日が再投稿の日です";
  if (diff === 1) return "明日（" + item.nextDate + "）";
  return "あと" + diff + "日（" + item.nextDate + "）";
}

/* 再投稿済みにする。戻り値は新しいitem（元は変更しない） */
function applyRepost(item, rewritten, todayStr) {
  var count = clampCount(item.repostCount) + 1;
  var next = Object.assign({}, item);
  next.body = String(rewritten || item.body);
  next.repostCount = count;
  next.lastRepostedDate = todayStr;
  next.nextDate = addDays(todayStr, clampInterval(item.intervalDays));
  next.archived = count >= MAX_REPOST;
  next.history = (Array.isArray(item.history) ? item.history.slice() : [])
    .concat([{ date: todayStr, body: next.body }]);
  next.updatedAt = todayStr;
  return next;
}

/* 見送り: 次回予定を7日後ろへ（今日より前にはしない） */
function applySnooze(item, todayStr) {
  var base = diffDays(todayStr, item.nextDate);
  var from = (base !== null && base > 0) ? item.nextDate : todayStr;
  var next = Object.assign({}, item);
  next.nextDate = addDays(from, 7);
  next.updatedAt = todayStr;
  return next;
}

function stats(items, todayStr) {
  var due = 0, week = 0, active = 0, totalReposts = 0;
  items.forEach(function (it) {
    totalReposts += clampCount(it.repostCount);
    var st = statusOf(it, todayStr);
    if (st !== "archived") active += 1;
    if (st === "due") due += 1;
    if (st === "due" || st === "week") week += 1;
  });
  return { due: due, week: week, active: active, totalReposts: totalReposts, total: items.length };
}

function sortItems(items) {
  return items.slice().sort(function (a, b) {
    var aa = a.archived ? 1 : 0, bb = b.archived ? 1 : 0;
    if (aa !== bb) return aa - bb;
    if (a.nextDate !== b.nextDate) return a.nextDate < b.nextDate ? -1 : 1;
    return String(a.id) < String(b.id) ? -1 : 1;
  });
}

function normalizeItem(raw, todayStr) {
  if (!raw || typeof raw !== "object") return null;
  var body = String(raw.body || "").trim();
  if (!body) return null;
  var posted = parseDateStr(raw.postedDate) ? raw.postedDate : todayStr;
  var interval = clampInterval(raw.intervalDays);
  var count = clampCount(raw.repostCount);
  var next = parseDateStr(raw.nextDate) ? raw.nextDate : addDays(posted, interval);
  return {
    id: String(raw.id || ("id-" + Math.random().toString(36).slice(2, 10))),
    body: body.slice(0, 2000),
    platform: PLATFORMS[raw.platform] ? raw.platform : "x",
    postedDate: posted,
    url: String(raw.url || "").slice(0, 500),
    reaction: String(raw.reaction || "").slice(0, 200),
    memo: String(raw.memo || "").slice(0, 500),
    intervalDays: interval,
    repostCount: count,
    nextDate: next,
    lastRepostedDate: parseDateStr(raw.lastRepostedDate) ? raw.lastRepostedDate : "",
    archived: Boolean(raw.archived) || count >= MAX_REPOST,
    history: Array.isArray(raw.history) ? raw.history.filter(function (h) {
      return h && parseDateStr(h.date) && typeof h.body === "string";
    }).slice(-MAX_REPOST) : [],
    createdAt: parseDateStr(raw.createdAt) ? raw.createdAt : todayStr,
    updatedAt: parseDateStr(raw.updatedAt) ? raw.updatedAt : todayStr
  };
}

function normalizeState(raw, todayStr) {
  var items = [];
  if (raw && Array.isArray(raw.items)) {
    raw.items.forEach(function (r) {
      var it = normalizeItem(r, todayStr);
      if (it) items.push(it);
    });
  }
  return { items: items };
}

function sampleItems(todayStr) {
  return [
    {
      id: "sample-1",
      body: "【サンプル】副業の作業、全部見ると疲れて何も手につかない日がありました。\nそこで「今日やる1つ」だけを決めるようにしたら、5分でも進む日が増えました。",
      platform: "x", postedDate: addDays(todayStr, -8), url: "",
      reaction: "表示320 / いいね4", memo: "サンプルです。編集・削除できます。",
      intervalDays: 7, repostCount: 0, nextDate: addDays(todayStr, -1),
      lastRepostedDate: "", archived: false, history: [],
      createdAt: todayStr, updatedAt: todayStr
    },
    {
      id: "sample-2",
      body: "【サンプル】noteの記事、無料部分をどこまで厚くするかで毎回迷います。\n自分の数字（購入0も含めて）を先に出す形を試しています。",
      platform: "threads", postedDate: addDays(todayStr, -3), url: "",
      reaction: "いいね12 / 保存2", memo: "サンプルです。",
      intervalDays: 7, repostCount: 1, nextDate: addDays(todayStr, 4),
      lastRepostedDate: addDays(todayStr, -3), archived: false, history: [],
      createdAt: todayStr, updatedAt: todayStr
    },
    {
      id: "sample-3",
      body: "【サンプル】AIに記事の下書きを頼むとき、依頼文の型を決めてから直しが減りました。\n場面・数字・自分の言葉、この3つを入れるのが効いています。",
      platform: "x", postedDate: addDays(todayStr, -40), url: "",
      reaction: "表示2,100 / いいね38 / 保存11", memo: "サンプルです。あと1回で完了になります。",
      intervalDays: 14, repostCount: 2, nextDate: todayStr,
      lastRepostedDate: addDays(todayStr, -14), archived: false, history: [],
      createdAt: todayStr, updatedAt: todayStr
    }
  ];
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    MAX_REPOST: MAX_REPOST, TEMPLATES: TEMPLATES,
    addDays: addDays, diffDays: diffDays, clampInterval: clampInterval,
    clampCount: clampCount, firstLine: firstLine, replaceFirstLine: replaceFirstLine,
    checkRewrite: checkRewrite, statusOf: statusOf, dueLabel: dueLabel,
    applyRepost: applyRepost, applySnooze: applySnooze, stats: stats,
    sortItems: sortItems, normalizeItem: normalizeItem,
    normalizeState: normalizeState, sampleItems: sampleItems
  };
}

/* ---------- ブラウザUI ---------- */

if (typeof document !== "undefined") {
  var todayStr = toDateStr(new Date());
  var state = load();
  var editingId = null;
  var rewritingId = null;

  function load() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      return normalizeState(raw ? JSON.parse(raw) : null, todayStr);
    } catch (e) {
      return { items: [] };
    }
  }
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* 保存失敗時は表示のみ継続 */ }
  }
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  var toastTimer = null;
  function toast(msg) {
    var el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("show"); }, 2600);
  }
  function copyText(text, doneMsg) {
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); toast(doneMsg); }
      catch (e) { toast("コピーできませんでした。手動で選択してコピーしてください。"); }
      document.body.removeChild(ta);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast(doneMsg); }, fallback);
    } else { fallback(); }
  }
  function findItem(id) {
    for (var i = 0; i < state.items.length; i++) {
      if (state.items[i].id === id) return state.items[i];
    }
    return null;
  }
  function replaceItem(next) {
    state.items = state.items.map(function (it) { return it.id === next.id ? next : it; });
    save(); render();
  }

  function cardHtml(item) {
    var st = statusOf(item, todayStr);
    var meta = [];
    meta.push('<span class="badge' + (st === "due" ? " due" : "") + '">' + esc(dueLabel(item, todayStr)) + "</span>");
    meta.push("<span>" + esc(PLATFORMS[item.platform] || item.platform) + "</span>");
    meta.push("<span>投稿日 " + esc(item.postedDate) + "</span>");
    meta.push("<span>再投稿 " + clampCount(item.repostCount) + "/" + MAX_REPOST + "回・間隔" + item.intervalDays + "日</span>");
    if (item.reaction) meta.push("<span>反応：" + esc(item.reaction) + "</span>");
    if (item.url) meta.push('<a href="' + esc(item.url) + '" target="_blank" rel="noopener">元の投稿</a>');
    if (item.memo) meta.push("<span>" + esc(item.memo) + "</span>");

    var actions = "";
    if (st !== "archived") {
      actions += '<button type="button" class="primary" data-act="rewrite" data-id="' + esc(item.id) + '">言い換えて出す</button>';
      actions += '<button type="button" data-act="snooze" data-id="' + esc(item.id) + '">7日見送る</button>';
      actions += '<button type="button" data-act="archive" data-id="' + esc(item.id) + '">完了にする</button>';
    } else {
      actions += '<button type="button" data-act="reopen" data-id="' + esc(item.id) + '">進行中に戻す</button>';
    }
    actions += '<button type="button" data-act="edit" data-id="' + esc(item.id) + '">編集</button>';

    return '<article class="card' + (st === "due" ? " due" : "") + (st === "archived" ? " archived" : "") + '">'
      + '<p class="body">' + esc(item.body) + "</p>"
      + '<div class="meta">' + meta.join("") + "</div>"
      + '<div class="actions">' + actions + "</div></article>";
  }

  function render() {
    var s = stats(state.items, todayStr);
    $("summary-grid").innerHTML = [
      [s.due, "今日出す候補"],
      [s.week, "7日以内に出す候補"],
      [s.active, "進行中のストック"],
      [s.totalReposts, "累計の再投稿回数"]
    ].map(function (pair) {
      return '<div class="stat"><div class="num">' + pair[0] + '</div><div class="label">' + pair[1] + "</div></div>";
    }).join("");

    var sorted = sortItems(state.items);
    var due = sorted.filter(function (it) { return statusOf(it, todayStr) === "due"; });
    $("due-list").innerHTML = due.map(cardHtml).join("");
    $("due-empty").hidden = due.length > 0;

    var filter = $("f-filter").value;
    var shown = sorted.filter(function (it) {
      var st = statusOf(it, todayStr);
      if (filter === "active") return st !== "archived";
      if (filter === "due") return st === "due";
      if (filter === "week") return st === "due" || st === "week";
      if (filter === "archived") return st === "archived";
      return true;
    });
    $("list").innerHTML = shown.map(cardHtml).join("");
    $("list-empty").hidden = shown.length > 0;
  }

  /* 追加 */
  $("f-posted").value = todayStr;
  $("add-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var item = normalizeItem({
      id: "id-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      body: $("f-body").value,
      platform: $("f-platform").value,
      postedDate: $("f-posted").value || todayStr,
      url: $("f-url").value.trim(),
      reaction: $("f-reaction").value.trim(),
      intervalDays: Number($("f-interval").value)
    }, todayStr);
    if (!item) { toast("投稿文を入力してください。"); return; }
    state.items.push(item);
    save(); render();
    $("f-body").value = ""; $("f-url").value = ""; $("f-reaction").value = "";
    toast("登録しました。次回予定は " + item.nextDate + " です。");
  });

  $("f-filter").addEventListener("change", render);

  /* カードのボタン（イベント委譲） */
  document.querySelector("main").addEventListener("click", function (ev) {
    var btn = ev.target.closest ? ev.target.closest("button[data-act]") : null;
    if (!btn) return;
    var item = findItem(btn.getAttribute("data-id"));
    if (!item) return;
    var act = btn.getAttribute("data-act");
    if (act === "rewrite") openRewrite(item);
    else if (act === "snooze") {
      var next = applySnooze(item, todayStr);
      replaceItem(next);
      toast("7日見送りました。次回予定は " + next.nextDate + " です。");
    } else if (act === "archive") {
      var a = Object.assign({}, item, { archived: true, updatedAt: todayStr });
      replaceItem(a);
      toast("完了にしました。");
    } else if (act === "reopen") {
      if (clampCount(item.repostCount) >= MAX_REPOST) {
        toast("再投稿が上限（" + MAX_REPOST + "回）に達しています。編集で回数を下げると戻せます。");
        return;
      }
      replaceItem(Object.assign({}, item, { archived: false, updatedAt: todayStr }));
      toast("進行中に戻しました。");
    } else if (act === "edit") openEditor(item);
  });

  /* 言い換えダイアログ */
  function openRewrite(item) {
    rewritingId = item.id;
    $("r-original-first").textContent = firstLine(item.body);
    $("r-body").value = item.body;
    $("r-checked").checked = false;
    updateRewriteWarning();
    $("rewrite-dialog").showModal();
  }
  function updateRewriteWarning() {
    var item = findItem(rewritingId);
    if (!item) return;
    var check = checkRewrite(item.body, $("r-body").value);
    $("r-warning").textContent = check.ok ? "" : check.reason;
  }
  $("r-templates").innerHTML = TEMPLATES.map(function (t, i) {
    return '<button type="button" data-template="' + i + '">' + esc(t.label) + "：" + esc(t.first) + "</button>";
  }).join("");
  $("r-templates").addEventListener("click", function (ev) {
    var btn = ev.target.closest ? ev.target.closest("button[data-template]") : null;
    if (!btn) return;
    var t = TEMPLATES[Number(btn.getAttribute("data-template"))];
    $("r-body").value = replaceFirstLine($("r-body").value, t.first);
    $("r-checked").checked = false;
    updateRewriteWarning();
    $("r-body").focus();
  });
  $("r-body").addEventListener("input", updateRewriteWarning);
  $("r-copy").addEventListener("click", function () {
    var item = findItem(rewritingId);
    if (!item) return;
    var check = checkRewrite(item.body, $("r-body").value);
    if (!check.ok) { toast(check.reason); return; }
    if (!$("r-checked").checked) {
      toast("「1行目を言い換えた」にチェックを入れてからコピーしてください。");
      return;
    }
    copyText($("r-body").value.trim(), "コピーしました。SNSに貼って投稿してください。");
  });
  $("r-done").addEventListener("click", function () {
    var item = findItem(rewritingId);
    if (!item) return;
    var check = checkRewrite(item.body, $("r-body").value);
    if (!check.ok) { toast(check.reason); return; }
    if (!$("r-checked").checked) {
      toast("「1行目を言い換えた」にチェックを入れてください。");
      return;
    }
    var next = applyRepost(item, $("r-body").value.trim(), todayStr);
    $("rewrite-dialog").close();
    replaceItem(next);
    toast(next.archived
      ? "再投稿" + MAX_REPOST + "回に達したので完了になりました。おつかれさまでした。"
      : "再投稿済みにしました。次回予定は " + next.nextDate + " です。");
  });

  /* 編集ダイアログ */
  function openEditor(item) {
    editingId = item.id;
    $("e-body").value = item.body;
    $("e-platform").value = item.platform;
    $("e-posted").value = item.postedDate;
    $("e-interval").value = String(item.intervalDays);
    $("e-next").value = item.nextDate;
    $("e-count").value = clampCount(item.repostCount);
    $("e-url").value = item.url;
    $("e-reaction").value = item.reaction;
    $("e-memo").value = item.memo;
    $("editor").showModal();
  }
  $("editor-form").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var item = findItem(editingId);
    if (!item) return;
    var next = normalizeItem(Object.assign({}, item, {
      body: $("e-body").value,
      platform: $("e-platform").value,
      postedDate: $("e-posted").value,
      intervalDays: Number($("e-interval").value),
      nextDate: $("e-next").value,
      repostCount: Number($("e-count").value),
      url: $("e-url").value.trim(),
      reaction: $("e-reaction").value.trim(),
      memo: $("e-memo").value.trim(),
      archived: Number($("e-count").value) >= MAX_REPOST ? true : item.archived && clampCount(item.repostCount) < MAX_REPOST,
      updatedAt: todayStr
    }), todayStr);
    if (!next) { toast("投稿文を入力してください。"); return; }
    $("editor").close();
    replaceItem(next);
    toast("保存しました。");
  });
  $("e-delete").addEventListener("click", function () {
    if (!editingId) return;
    if (!confirm("この投稿を削除しますか？")) return;
    state.items = state.items.filter(function (it) { return it.id !== editingId; });
    save(); render();
    $("editor").close();
    toast("削除しました。");
  });

  document.querySelectorAll("[data-close]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var dlg = btn.closest("dialog");
      if (dlg) dlg.close();
    });
  });

  /* サンプル・書き出し・読み込み */
  $("btn-sample").addEventListener("click", function () {
    var existing = {};
    state.items.forEach(function (it) { existing[it.id] = true; });
    var added = 0;
    sampleItems(todayStr).forEach(function (s) {
      if (!existing[s.id]) { state.items.push(s); added += 1; }
    });
    save(); render();
    toast(added > 0 ? "サンプルを" + added + "件入れました（編集・削除できます）。" : "サンプルはすでに入っています。");
  });
  $("btn-export").addEventListener("click", function () {
    var blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "repost-reminder-" + todayStr + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    toast("JSONを書き出しました。");
  });
  $("file-import").addEventListener("change", function (ev) {
    var file = ev.target.files && ev.target.files[0];
    if (!file) return;
    file.text().then(function (text) {
      try {
        var imported = normalizeState(JSON.parse(text), todayStr);
        if (!imported.items.length) { toast("読み込めるデータがありませんでした。"); return; }
        if (!confirm("今のデータを、読み込んだ" + imported.items.length + "件で置き換えますか？")) return;
        state = imported;
        save(); render();
        toast(imported.items.length + "件を読み込みました。");
      } catch (e) {
        toast("JSONの読み込みに失敗しました。ファイルを確認してください。");
      }
      ev.target.value = "";
    });
  });

  render();
}
