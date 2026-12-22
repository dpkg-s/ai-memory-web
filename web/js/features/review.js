import { api } from "../core/api.js";
import { S, toast } from "../core/store.js";

/* ======================================================================
 * 入库审核页（2026-12-22，主人选型 B + 弹窗提醒）
 *
 * 数据面全部经 `/api/call` → MCP 工具 `memory_review`（不在前端重实现判据）：
 *   list / show / approve / reject / merge / supersede / audit
 * 工具返回的是**文本**（与其它 MCP 工具一致），这里只做展示用的行解析 ——
 * 解析失败时详情页仍显示原文（不隐藏信息），列表退回空态 + 原文可读。
 *
 * 提醒（「弹窗提醒」）：
 *   进 web 时 + 每 60 秒查一次待审数量（`memory_review(action="list", limit=1)`，
 *   只取头部总数、不拉列表正文）；有**新**的待审条目就弹一条 warn toast，
 *   数量不变不重复打扰；0 条时复位。侧栏「审核」上的圆点实时显示 pending。
 *   ⚠️ 仅 admin（owner 权级）才轮询：memory_review 走 @_owner_gate，operator /
 *   viewer 调了也只会 403/拒绝，轮询只是白烧请求。
 * ==================================================================== */

var ID_RE = /^\d{8}-\d{6}-[0-9a-f]{4}$/;

/* 动作中文名（审计 / 回执共用） */
var ACTION_ZH = {
  approved: "已批准入库",
  rejected: "已拒绝",
  merged: "已合并",
  superseded: "已替代",
  approve: "已批准入库",
  reject: "已拒绝",
  merge: "已合并",
  supersede: "已替代",
  auto_approve: "自动放行",
  auto_reject: "自动拒绝",
  auto_escalate: "自动转人工",
  auto_format_fix: "格式自动修复",
  auto_approve_failed: "自动放行失败",
  tidy_apply: "库后整理",
  fail: "处理失败",
};

function actionZh(a) {
  return ACTION_ZH[a] || a || "—";
}

/* 统一调用入口：resolve 为 {ok, text}。
   业务错误沿工具约定以「错误：」文本表达（isError=false），这里归一成 ok:false
   让调用方一致处理；网络/401 照常 reject。 */
function callReview(action, extra) {
  var args = Object.assign({ action: action }, extra || {});
  return api
    .post("/api/call", { tool: "memory_review", arguments: args })
    .then(function (d) {
      var text = String((d && d.text) || "");
      var failed = !!(d && d.isError) || /^错误[：:]/.test(text.trim());
      return { ok: !failed, text: text };
    });
}

/* 解析 list 文本。格式（server.py memory_review）：
 *   待审核条目：N 条（审核模式：auto）
 *   - <id> | <title> | <tool> | <created_at> | <flags>
 * 标题里理论上可能含 " | " ⇒ 从右侧剥 flags / created_at / tool，剩余归标题。 */
function parseList(text) {
  var t = String(text || "");
  var mode = "";
  var mm = /审核模式[：:]\s*([a-z]+)/.exec(t);
  if (mm) mode = mm[1];
  var items = [];
  var lines = t.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.indexOf("- ") !== 0) continue;
    var parts = line.slice(2).split(" | ");
    if (parts.length < 5) continue;
    var id = parts[0].trim();
    if (!ID_RE.test(id)) continue;
    var flags = parts.pop();
    var created = parts.pop();
    var tool = parts.pop();
    items.push({
      id: id,
      title: parts.join(" | "),
      tool: tool,
      created_at: created,
      flags: flags,
    });
  }
  var empty = t.indexOf("没有待审核条目") >= 0;
  var hm = /待审核条目[：:]\s*(\d+)\s*条/.exec(t);
  var total = hm ? parseInt(hm[1], 10) : empty ? 0 : items.length;
  return { mode: mode, items: items, total: total, empty: empty };
}

/* 解析 audit 文本：
 *   - <at> | <action> | <item_id> | <title> | <note> | by <actor>
 * note 可能含 " | " ⇒ 先切掉尾部 " | by <actor>"，再从头剥 3 段，尾段为 note，
 * 中间归 title。 */
function parseAudit(text) {
  var t = String(text || "");
  if (t.indexOf("暂无审核审计记录") >= 0) return [];
  var out = [];
  var lines = t.split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (line.indexOf("- ") !== 0) continue;
    var body = line.slice(2);
    var actor = "";
    var by = body.lastIndexOf(" | by ");
    if (by >= 0) {
      actor = body.slice(by + 6);
      body = body.slice(0, by);
    }
    var parts = body.split(" | ");
    if (parts.length < 4) continue;
    var at = parts.shift();
    var action = parts.shift();
    var itemId = parts.shift();
    var note = parts.length >= 2 ? parts.pop() : "";
    out.push({
      at: at,
      action: action,
      item_id: itemId,
      title: parts.join(" | "),
      note: note,
      actor: actor,
    });
  }
  return out;
}

function statusOfShow(text) {
  var m = /-\s*状态[：:]\s*(\S+)/.exec(String(text || ""));
  return m ? m[1] : "";
}

function firstLine(text) {
  return String(text || "").split(/\r?\n/)[0] || "";
}

/* 载入待审核列表（页面用）。失败保留 error 供模板显示。 */
function loadReviewList() {
  var r = S.review;
  r.loading = true;
  r.error = "";
  return callReview("list", { limit: 50 })
    .then(function (res) {
      r.loading = false;
      if (!res.ok) {
        r.error = res.text || "读取待审核队列失败";
        return null;
      }
      var p = parseList(res.text);
      r.loaded = true;
      r.mode = p.mode;
      r.items = p.items;
      r.total = p.total;
      r.empty = p.empty;
      r.pending = p.total;
      /* 页面已把当前待审清单展示给人看 ⇒ 同步提醒水位，避免 60s 后再弹一遍 */
      _notified = p.total;
      /* 当前选中的条目被处理掉了 ⇒ 清掉详情，别留一份过期正文 */
      if (r.activeId) {
        var still = p.items.some(function (x) {
          return x.id === r.activeId;
        });
        if (!still) clearDetail();
      }
      return p;
    })
    .catch(function (e) {
      r.loading = false;
      r.error = e.message || "读取待审核队列失败";
      return null;
    });
}

function clearDetail() {
  var r = S.review;
  r.activeId = "";
  r.detail = "";
  r.detailStatus = "";
  r.detailError = "";
}

function loadReviewDetail(id) {
  var r = S.review;
  r.activeId = id;
  r.detail = "";
  r.detailStatus = "";
  r.detailError = "";
  r.detailLoading = true;
  return callReview("show", { item_id: id })
    .then(function (res) {
      if (r.activeId !== id) return null;
      r.detailLoading = false;
      if (!res.ok) {
        r.detailError = res.text || "读取条目详情失败";
        return null;
      }
      r.detail = res.text;
      r.detailStatus = statusOfShow(res.text);
      return res.text;
    })
    .catch(function (e) {
      if (r.activeId !== id) return null;
      r.detailLoading = false;
      r.detailError = e.message || "读取条目详情失败";
      return null;
    });
}

function loadReviewAudit(force) {
  var r = S.review;
  if (r.auditLoaded && !force) return Promise.resolve(r.audit);
  r.auditLoading = true;
  r.auditError = "";
  return callReview("audit", { limit: 50 })
    .then(function (res) {
      r.auditLoading = false;
      if (!res.ok) {
        r.auditError = res.text || "读取审核审计失败";
        return null;
      }
      r.auditLoaded = true;
      r.audit = parseAudit(res.text);
      return r.audit;
    })
    .catch(function (e) {
      r.auditLoading = false;
      r.auditError = e.message || "读取审核审计失败";
      return null;
    });
}

/* 执行一个审核动作。resolve 为 callReview 的 {ok, text}。
   成功后刷新待审列表、清详情、复位提醒计数（若已清空）。 */
function runReviewAction(action, itemId, note, target) {
  var r = S.review;
  var extra = { item_id: itemId };
  if (note) extra.note = note;
  if (target) extra.target = target;
  r.busy = true;
  return callReview(action, extra)
    .then(function (res) {
      r.busy = false;
      if (res.ok) {
        clearDetail();
        r.auditLoaded = false; // 审计已变，下次进审计页重拉
        r.audit = [];
        loadReviewList();
      }
      return res;
    })
    .catch(function (e) {
      r.busy = false;
      return { ok: false, text: e.message || "操作失败" };
    });
}

/* ---------------- 弹窗提醒 + 侧栏圆点 ---------------- */

var _timer = null;
var _tickTimer = null;
var _notified = 0;

/* 谁能轮询：必须是 admin（空 role = 回环免鉴权/首帧未定，按不裁剪放行）。 */
function canReviewRemind() {
  if (S.authRequired) return false;
  if (!S.role) return !!S.ready;
  return S.role === "admin";
}

function remindTick() {
  if (!canReviewRemind()) return Promise.resolve(null);
  return callReview("list", { limit: 1 })
    .then(function (res) {
      if (!res.ok) return null; // 旧版 MCP 无此工具 / 服务端未开启：静默
      var p = parseList(res.text);
      S.review.pending = p.total;
      if (p.total > 0 && p.total !== _notified) {
        _notified = p.total;
        toast(
          "warn",
          "有 " + p.total + " 条入库审核待处理",
          "自动审核只把例外转人工。到左侧「审核」页批准 / 拒绝 / 合并。",
          9000,
        );
      } else if (p.total === 0) {
        _notified = 0;
      }
      return p;
    })
    .catch(function () {
      return null;
    });
}

/* 启动提醒：幂等（重复调用只补一次即时检查）。 */
function startReviewWatch() {
  if (!_timer) {
    _timer = setInterval(remindTick, 60000);
    /* 稍等 boot 的 /api/session 落地，避免未登录态误发一次 401 */
    _tickTimer = setTimeout(remindTick, 1200);
  } else {
    remindTick();
  }
}

export {
  ACTION_ZH,
  actionZh,
  callReview,
  parseList,
  parseAudit,
  statusOfShow,
  firstLine,
  loadReviewList,
  loadReviewDetail,
  clearDetail,
  loadReviewAudit,
  runReviewAction,
  remindTick,
  startReviewWatch,
};
