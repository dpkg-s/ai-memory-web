import { S, askConfirm, toast } from "../core/store.js";
import {
  actionZh,
  clearDetail,
  firstLine,
  loadReviewAudit,
  loadReviewDetail,
  loadReviewList,
  runReviewAction,
} from "../features/review.js";

/* ======================================================================
 * 入库审核页（2026-12-22，主人选型 B：侧栏新增「审核」页 + 弹窗提醒）
 *
 * 形态：
 *   · 顶部分段：待审核 / 审计记录
 *   · 待审核：左列表（ID / 标题 / 工具 / 告警），右详情（memory_review show 原文
 *     + 四动作：批准 / 拒绝 / 合并 / 替代）。动作结果立即回写列表 + 审计。
 *   · 审计记录：memory_review audit 的条目化展示。
 *
 * 权限：memory_review 走 @_owner_gate（owner = 管理员），故 router 的
 * PAGE_ROLES 只对 admin 开放；本地回环免鉴权时 role 为空 ⇒ 按不裁剪处理。
 * ==================================================================== */

var ReviewPage = {
  data: function () {
    return {
      S: S,
      tab: "pending",
      formKind: "",
      formNote: "",
      formTarget: "",
    };
  },
  computed: {
    r: function () {
      return S.review;
    },
    canUse: function () {
      return !S.role || S.role === "admin";
    },
    currentItem: function () {
      var id = this.r.activeId;
      var list = this.r.items || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === id) return list[i];
      }
      return null;
    },
    subText: function () {
      var r = this.r;
      if (r.loading && !r.loaded) return "加载中…";
      var s = r.total + " 条待审";
      if (r.mode) s += " · 审核模式 " + r.mode;
      return s;
    },
    emptyText: function () {
      var m = this.r.mode;
      if (m === "auto") return "自动审核（auto）：规则全过自动放行，只有例外才进入待审核队列。";
      if (m === "all") return "全量人工审核（all）：新的写入会先进入这里等待处理。";
      if (m === "off") return "审核档位为 off：写入直接入库，不经过队列。";
      return "当前没有待审核条目。";
    },
    errHint: function () {
      return (
        "若提示未知工具，说明当前 MCP 服务尚未加载 memory_review" +
        "（需重启或更新到含入库审核的版本）。"
      );
    },
    needsTarget: function () {
      return this.formKind === "merge" || this.formKind === "supersede";
    },
    formTitle: function () {
      return this.formKind === "reject"
        ? "拒绝该条目"
        : this.formKind === "merge"
          ? "合并到既有条目"
          : this.formKind === "supersede"
            ? "替代旧条目"
            : "";
    },
    formHint: function () {
      if (this.formKind === "reject")
        return "不写入记忆库，档案移入 .review/done 留档。";
      if (this.formKind === "merge")
        return "把本条正文并入 target 指向的既有条目，本条入 done 留档。";
      if (this.formKind === "supersede")
        return "批准写入本条，并把 target 旧条目标记为 deprecated。";
      return "";
    },
    formButton: function () {
      return this.formKind === "reject"
        ? "确认拒绝"
        : this.formKind === "merge"
          ? "确认合并"
          : "确认替代";
    },
  },
  mounted: function () {
    this.formKind = "";
    this.formNote = "";
    this.formTarget = "";
    if (this.canUse && !this.r.loaded) loadReviewList();
    if (this.canUse && this.tab === "audit" && !this.r.auditLoaded)
      loadReviewAudit();
  },
  methods: {
    zh: actionZh,
    refresh: function () {
      loadReviewList();
    },
    refreshAudit: function () {
      loadReviewAudit(true);
    },
    setTab: function (t) {
      this.tab = t;
      this.formKind = "";
      if (t === "audit" && !this.r.auditLoaded) loadReviewAudit();
      if (t === "pending" && !this.r.loaded) loadReviewList();
    },
    pick: function (it) {
      if (this.r.busy || !it || !it.id) return;
      this.formKind = "";
      this.formNote = "";
      this.formTarget = "";
      loadReviewDetail(it.id);
    },
    openForm: function (kind) {
      this.formKind = kind;
      this.formNote = "";
      this.formTarget = "";
    },
    cancelForm: function () {
      this.formKind = "";
      this.formNote = "";
      this.formTarget = "";
    },
    askApprove: function () {
      var self = this;
      var it = this.currentItem;
      var title = it ? it.title : "该条目";
      askConfirm(
        "批准入库",
        "将把「" + title + "」按原始参数写入记忆库，写后自动刷新索引。",
        "批准",
        function () {
          self.doAction("approve");
        },
        false,
      );
    },
    submitForm: function () {
      if (this.r.busy) return;
      if (this.needsTarget && !this.formTarget.trim()) {
        toast("warn", "请填写目标条目标题", "merge / supersede 需要精确的既有条目标题。");
        return;
      }
      this.doAction(this.formKind);
    },
    doAction: function (kind) {
      var self = this;
      var r = this.r;
      if (!kind || r.busy) return;
      var id = r.activeId;
      if (!id) return;
      var note = this.formNote.trim();
      var target = this.formTarget.trim();
      if ((kind === "merge" || kind === "supersede") && !target) {
        toast("warn", "请填写目标条目标题", "");
        return;
      }
      runReviewAction(kind, id, note, target).then(function (res) {
        if (!res.ok) {
          toast("err", "审核操作未完成", (res.text || "").slice(0, 320));
          return;
        }
        toast("ok", actionZh(kind), firstLine(res.text));
        self.formKind = "";
        self.formNote = "";
        self.formTarget = "";
        if (self.tab === "audit") loadReviewAudit(true);
      });
    },
    closeDetail: function () {
      if (this.r.busy) return;
      clearDetail();
      this.formKind = "";
    },
  },
  template: `
<div class="page rv-page">
  <div class="ac-seg" role="tablist" v-if="canUse">
    <button role="tab" :aria-selected="tab==='pending'" :class="{on:tab==='pending'}" @click="setTab('pending')">
      <span v-html="svg('inbox')"></span>待审核
      <span class="tag" v-if="r.total">{{ r.total }}</span>
    </button>
    <button role="tab" :aria-selected="tab==='audit'" :class="{on:tab==='audit'}" @click="setTab('audit')">
      <span v-html="svg('clock')"></span>审计记录
    </button>
  </div>

  <div class="hint" style="margin-bottom:12px" v-if="canUse && r.mode">
    审核模式：<b class="mono">{{ r.mode }}</b> · 自动审核为主，只有例外条目会进入待审核队列。
  </div>

  <div class="banner err" v-if="!canUse" style="align-items:center">
    <span v-html="svg('shield')"></span>
    <div><b>仅管理员可用</b>
      <div class="small">入库审核队列是 owner 权级工具，请用管理员账号登录。</div></div>
  </div>

  <div class="banner err" v-if="canUse && r.error" style="align-items:flex-start">
    <span v-html="svg('alert')"></span>
    <div><b>无法读取待审核队列</b>
      <div class="small mono" style="white-space:pre-wrap">{{ r.error }}</div>
      <div class="small faint" style="margin-top:4px">{{ errHint }}</div>
      <div style="margin-top:8px"><button class="btn btn-sm" @click="refresh">重试</button></div>
    </div>
  </div>

  <template v-if="canUse && tab==='pending'">
    <div class="ac-grid">
      <div class="ac-main">
        <x-card title="待审核队列" :sub="subText">
          <template #actions>
            <button class="btn btn-sm" @click="refresh" :class="{loading:r.loading}">刷新</button>
          </template>
          <div class="list" v-if="r.items.length">
            <div class="list-item" v-for="it in r.items" :key="it.id"
                 :class="{active:r.activeId===it.id}" role="button" tabindex="0"
                 @click="pick(it)" @keyup.enter="pick(it)">
              <div class="li-main">
                <div class="li-title">{{ it.title || "（无标题）" }}</div>
                <div class="li-sub">
                  <span class="mono">{{ it.id }}</span> · {{ it.tool }} · {{ it.created_at }}
                </div>
                <div class="small" style="color:var(--warn);margin-top:4px"
                     v-if="it.flags && it.flags !== '无告警'">{{ it.flags }}</div>
              </div>
            </div>
          </div>
          <x-empty v-else-if="r.loaded && !r.loading" icon="check"
                   title="没有待审核条目" :text="emptyText"></x-empty>
          <div class="hint" v-else-if="r.loading">加载中…</div>
        </x-card>
      </div>

      <div class="ac-side">
        <x-card title="条目详情" :sub="r.activeId || '未选择'">
          <template #actions>
            <button class="btn btn-sm" v-if="r.activeId" :disabled="r.busy" @click="closeDetail">收起</button>
          </template>
          <div class="hint" v-if="!r.activeId">
            在左侧选择一条待审核条目，查看正文、预检结果与可执行动作。
          </div>
          <template v-else>
            <div class="hint" v-if="r.detailLoading">读取详情中…</div>
            <div class="banner err" v-else-if="r.detailError" style="margin:0 0 10px">
              <div><b>无法读取详情</b><div class="small">{{ r.detailError }}</div></div>
            </div>
            <pre v-if="r.detail" class="mono"
                 style="margin:0;white-space:pre-wrap;word-break:break-word;font-size:12.4px;line-height:1.65;color:var(--text)">{{ r.detail }}</pre>
            <div v-if="r.detail && r.detailStatus==='pending'"
                 style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-sm btn-primary" :disabled="r.busy" @click="askApprove">批准入库</button>
              <button class="btn btn-sm" :disabled="r.busy" @click="openForm('reject')">拒绝</button>
              <button class="btn btn-sm" :disabled="r.busy" @click="openForm('merge')">合并到条目</button>
              <button class="btn btn-sm" :disabled="r.busy" @click="openForm('supersede')">替代旧条目</button>
            </div>
            <div class="ac-inline" v-if="r.detailStatus==='pending' && formKind">
              <div class="ac-inline-head"><b>{{ formTitle }}</b><span class="hint">{{ formHint }}</span></div>
              <div class="ac-inline-body">
                <input class="input" v-if="formKind!=='reject'" v-model="formTarget"
                       placeholder="目标条目标题（精确）" @keyup.enter="submitForm">
                <input class="input" v-model="formNote" placeholder="备注 / 原因（可选）" @keyup.enter="submitForm">
                <button class="btn btn-sm" :class="formKind==='reject' ? 'btn-danger' : 'btn-primary'"
                        :disabled="r.busy" @click="submitForm">{{ formButton }}</button>
                <button class="btn btn-sm" :disabled="r.busy" @click="cancelForm">取消</button>
              </div>
            </div>
          </template>
        </x-card>
      </div>
    </div>
  </template>

  <template v-if="canUse && tab==='audit'">
    <div class="ac-grid">
      <div class="ac-main">
        <x-card title="审核审计" :sub="(r.audit.length || 0) + ' 条'">
          <template #actions>
            <button class="btn btn-sm" @click="refreshAudit" :class="{loading:r.auditLoading}">刷新</button>
          </template>
          <div class="banner err" v-if="r.auditError" style="margin:0 0 10px">
            <div><b>无法读取审计记录</b><div class="small mono" style="white-space:pre-wrap">{{ r.auditError }}</div>
              <div class="small faint" style="margin-top:4px">{{ errHint }}</div></div>
          </div>
          <div class="list" v-if="r.audit.length">
            <div class="list-item" v-for="(a,i) in r.audit" :key="i" style="cursor:default;align-items:flex-start">
              <div class="li-main">
                <div class="li-title">
                  <span class="pill">{{ zh(a.action) }}</span>
                  <span style="font-weight:500;margin-left:6px">{{ a.title || "（无标题）" }}</span>
                </div>
                <div class="li-sub">
                  <span class="mono">{{ a.at }}</span>
                  <span v-if="a.item_id && a.item_id !== '-'"> · <span class="mono">{{ a.item_id }}</span></span>
                  <span v-if="a.actor"> · by {{ a.actor }}</span>
                </div>
                <div class="small" v-if="a.note" style="margin-top:3px;color:var(--text-dim);white-space:pre-wrap">{{ a.note }}</div>
              </div>
            </div>
          </div>
          <x-empty v-else-if="r.auditLoaded && !r.auditLoading" icon="inbox"
                   title="暂无审计记录" text="批准 / 拒绝 / 合并 / 替代与自动审核动作都会记在这里。"></x-empty>
          <div class="hint" v-else-if="r.auditLoading">加载审计记录中…</div>
        </x-card>
      </div>
      <div class="ac-side">
        <x-card title="审计口径">
          <div class="hint" style="margin:0">
            所有审核动作写入 vault 根的 <code>.review/audit.jsonl</code>；
            被处理条目档案保留在 <code>.review/done/</code> 供追溯。
            本页只读展示，不修改任何审计内容。
          </div>
        </x-card>
      </div>
    </div>
  </template>
</div>`,
};

export { ReviewPage };
