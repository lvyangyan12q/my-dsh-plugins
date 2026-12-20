window.__ModuleLoader__.load({id:"dsh-central-agent",factory:(require)=>{var module={exports:{}};var exports=module.exports;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client.js
var client_exports = {};
__export(client_exports, {
  CentralAgentPanel: () => CentralAgentPanel,
  apply: () => apply,
  inject: () => inject,
  panelId: () => panelId,
  panelLabel: () => panelLabel
});
module.exports = __toCommonJS(client_exports);
var import_react = require("react");

// src/client-data.js
var JSON_CONTENT_TYPE = "application/json";
function unavailableTransport(reason) {
  return { ok: false, status: 0, body: null, transportError: reason };
}
function createTransport({ fetchImpl, basePath = "" } = {}) {
  const doFetch = fetchImpl === void 0 ? globalThis.fetch?.bind(globalThis) : fetchImpl;
  return async function request(descriptor = {}) {
    if (typeof doFetch !== "function") {
      return unavailableTransport("\u5F53\u524D\u73AF\u5883\u6CA1\u6709\u53EF\u7528\u7684 fetch \u5B9E\u73B0\uFF0C\u65E0\u6CD5\u8FDE\u63A5\u4E2D\u67A2\u670D\u52A1");
    }
    if (typeof descriptor.path !== "string" || descriptor.path.trim() === "") {
      return unavailableTransport("\u8BF7\u6C42\u7F3A\u5C11 path\uFF0C\u672A\u53D1\u9001");
    }
    const method = (descriptor.method ?? "GET").toUpperCase();
    const query = descriptor.query && typeof descriptor.query === "object" ? descriptor.query : null;
    let url = `${basePath}${descriptor.path}`;
    if (query) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query)) {
        if (value === void 0 || value === null) continue;
        params.set(key, String(value));
      }
      const serialized = params.toString();
      if (serialized !== "") url += `?${serialized}`;
    }
    const init = { method, headers: {} };
    if (descriptor.signal) init.signal = descriptor.signal;
    if (method !== "GET" && method !== "HEAD" && descriptor.body !== void 0) {
      init.headers["content-type"] = JSON_CONTENT_TYPE;
      init.body = JSON.stringify(descriptor.body);
    }
    let response;
    try {
      response = await doFetch(url, init);
    } catch (error) {
      return unavailableTransport(String(error?.message ?? error));
    }
    if (!response || typeof response.status !== "number") {
      return unavailableTransport("\u4E2D\u67A2\u670D\u52A1\u8FD4\u56DE\u4E86\u65E0\u6CD5\u8BC6\u522B\u7684\u54CD\u5E94\u5BF9\u8C61");
    }
    let body = null;
    let parseError = null;
    try {
      const text = await response.text();
      if (text !== "") body = JSON.parse(text);
    } catch (error) {
      parseError = String(error?.message ?? error);
    }
    if (!response.ok) {
      return { ok: false, status: response.status, body: body && typeof body === "object" ? body : null };
    }
    if (parseError !== null) {
      return {
        ok: false,
        status: response.status,
        body: null,
        transportError: `\u4E2D\u67A2\u670D\u52A1\u54CD\u5E94\u4E0D\u662F\u5408\u6CD5 JSON\uFF1A${parseError}`
      };
    }
    return { ok: true, status: response.status, body };
  };
}

// src/client-view.js
var MESSAGE_STATE_SEQUENCE = Object.freeze(["saved", "admitted", "seen", "processed"]);
var MESSAGE_STATES = Object.freeze({
  saved: {
    label: "\u5DF2\u4FDD\u5B58",
    order: 0,
    terminal: false,
    attention: false,
    timestamp: "createdAt",
    detail: "\u5DF2\u5199\u5165\u4EFB\u52A1\u8BB0\u5F55\uFF1B\u5C1A\u672A\u786E\u8BA4\u5BBF\u4E3B\u63A5\u7EB3\uFF0C\u4E0D\u4EE3\u8868\u6267\u884C\u4F1A\u8BDD\u5DF2\u770B\u5230\u6216\u5904\u7406\u3002"
  },
  admitted: {
    label: "\u5DF2\u63A5\u7EB3",
    order: 1,
    terminal: false,
    attention: false,
    timestamp: "admittedAt",
    detail: "\u5BBF\u4E3B\u5DF2\u63A5\u7EB3\u6295\u9012\uFF1B\u6A21\u578B\u662F\u5426\u770B\u5230\u3001\u8981\u6C42\u662F\u5426\u5904\u7406\u4ECD\u9700\u540E\u7EED\u8BC1\u636E\u3002"
  },
  seen: {
    label: "\u5DF2\u770B\u5230",
    order: 2,
    terminal: false,
    attention: false,
    timestamp: "seenAt",
    detail: "\u5BBF\u4E3B\u65E5\u5FD7\u8BC1\u660E\u6A21\u578B\u5DF2\u770B\u5230\u8FD9\u6761\u8F93\u5165\uFF1B\u662F\u5426\u5904\u7406\u4ECD\u4EE5 processed \u8BC1\u636E\u4E3A\u51C6\u3002"
  },
  processed: {
    label: "\u5DF2\u5904\u7406",
    order: 3,
    terminal: true,
    attention: false,
    timestamp: "processedAt",
    detail: "\u6267\u884C\u4F1A\u8BDD\u7ED9\u51FA\u4E86\u5DF2\u5904\u7406\u8BC1\u636E\uFF1B\u8FD9\u662F\u6D88\u606F\u7EA7\u7EC8\u6001\uFF0C\u4E0D\u7B49\u4E8E\u4EFB\u52A1\u5B8C\u6210\u3002"
  },
  failed: {
    label: "\u6295\u9012\u5931\u8D25",
    order: null,
    terminal: true,
    attention: true,
    timestamp: "failedAt",
    detail: "\u5BBF\u4E3B\u660E\u786E\u62D2\u7EDD\u6216\u6295\u9012\u5931\u8D25\uFF1B\u6309\u56DB\u6001\u8BB0\u5F55\u663E\u793A\uFF0C\u4E0D\u5192\u5145\u5DF2\u63A5\u7EB3\u3002"
  },
  superseded: {
    label: "\u5DF2\u88AB\u53D6\u4EE3",
    order: null,
    terminal: true,
    attention: false,
    timestamp: null,
    detail: "\u4EFB\u52A1\u505C\u6B62\u6216\u65B0\u8F93\u5165\u53D6\u4EE3\u4E86\u8FD9\u6761\u6D88\u606F\uFF1B\u4E0D\u518D\u7B49\u5F85\u540E\u7EED\u8BC1\u636E\u3002"
  }
});
var TASK_STATUSES = Object.freeze({
  clarification_required: { phase: "clarification", label: "\u5F85\u6F84\u6E05", decision: true, attention: false },
  dispatching: { phase: "analysis", label: "\u6D3E\u53D1\u4E2D", decision: false, attention: false },
  analysis_running: { phase: "analysis", label: "\u53EA\u8BFB\u5206\u6790\u4E2D", decision: false, attention: false },
  question_pending: { phase: "analysis", label: "\u7B49\u5F85\u56DE\u7B54", decision: false, attention: false },
  subtasks_dispatching: { phase: "analysis", label: "\u5B50\u4EFB\u52A1\u6D3E\u53D1\u4E2D", decision: false, attention: false },
  plan_ready: { phase: "decision", label: "\u7EDF\u4E00\u65B9\u6848\u5F85\u6279\u51C6", decision: true, attention: false },
  plan_incomplete: { phase: "decision", label: "\u7EDF\u4E00\u65B9\u6848\u4E0D\u5B8C\u6574", decision: true, attention: false },
  review_pending: { phase: "review", label: "\u7B49\u5F85\u72EC\u7ACB\u5BA1\u67E5", decision: false, attention: false },
  review_running: { phase: "review", label: "\u72EC\u7ACB\u5BA1\u67E5\u4E2D", decision: false, attention: false },
  reviewed: { phase: "decision", label: "\u5BA1\u67E5\u901A\u8FC7\uFF0C\u5F85\u9A8C\u6536\u6216\u6279\u51C6\u65B9\u6848", decision: true, attention: false },
  review_blocked: { phase: "decision", label: "\u5BA1\u67E5\u963B\u65AD", decision: true, attention: false },
  approved: { phase: "approved", label: "\u65B9\u6848\u5DF2\u6279\u51C6\uFF0C\u5F85\u5F00\u59CB\u5B9E\u65BD", decision: true, attention: false },
  implementing: { phase: "implementation", label: "\u5B9E\u65BD\u4E2D", decision: false, attention: false },
  accepted: { phase: "decision", label: "\u5DF2\u9A8C\u6536\uFF0C\u5F85\u6279\u51C6\u96C6\u6210", decision: true, attention: false },
  integrating: { phase: "integration", label: "\u96C6\u6210\u4E2D", decision: false, attention: false },
  integration_failed: { phase: "attention", label: "\u96C6\u6210\u5931\u8D25", decision: true, attention: true },
  needs_attention: { phase: "attention", label: "\u9700\u8981\u5904\u7406", decision: true, attention: true },
  stopping: { phase: "stop", label: "\u505C\u6B62\u6838\u5B9E\u4E2D", decision: true, attention: false },
  stopped: { phase: "stop", label: "\u5DF2\u505C\u6B62", decision: true, attention: false },
  stop_failed: { phase: "attention", label: "\u505C\u6B62\u5931\u8D25", decision: true, attention: true },
  completed: { phase: "completed", label: "\u5DF2\u5B8C\u6210", decision: false, attention: false }
});
var EVIDENCE_SECTION_IDS = Object.freeze([
  "task-detail",
  "report-summary",
  "review-conclusion",
  "recovery-package"
]);
var EVIDENCE_SECTIONS = Object.freeze({
  "task-detail": { label: "\u4EFB\u52A1\u8BE6\u60C5", source: "task" },
  "report-summary": { label: "\u62A5\u544A\u6458\u8981", source: "task" },
  "review-conclusion": { label: "\u5BA1\u67E5\u7ED3\u8BBA", source: "task" },
  "recovery-package": { label: "\u6062\u590D\u5305", source: "recovery" }
});
var IMPLEMENTED_ACTION_IDS = Object.freeze([
  "approve-plan",
  "start-implementation",
  "accept-result",
  "approve-integration",
  "stop",
  "verify-stop",
  "resume",
  "cleanup",
  "retrospective-confirm",
  "knowledge-maintenance"
]);
var ACTION_AREA_IDS = Object.freeze([...IMPLEMENTED_ACTION_IDS]);
var STOPPABLE_STATUSES = new Set(
  Object.keys(TASK_STATUSES).filter(
    (status) => !["completed", "stopping", "stopped", "stop_failed", "integration_failed"].includes(status)
  )
);
var RECOVERY_READY_RETROSPECTIVE = "draft_ready";
var nonEmptyString = (value) => typeof value === "string" && value.trim() !== "";
var missingEvidenceGap = (message) => ({ code: "evidence-missing", message });
function describeTaskStatus(status) {
  const known = TASK_STATUSES[status];
  if (!known) {
    return {
      status: status ?? null,
      known: false,
      phase: "unknown",
      label: "\u72B6\u6001\u672A\u77E5",
      decision: false,
      attention: true,
      gap: {
        code: "task-status-unknown",
        status: status ?? null,
        message: `\u4EFB\u52A1\u72B6\u6001 ${String(status)} \u4E0D\u5728\u5BA2\u6237\u7AEF\u5DF2\u5B9E\u73B0\u7684\u9636\u6BB5\u8868\u5185\uFF1B\u4E0D\u731C\u6D4B\u9636\u6BB5\u6216\u662F\u5426\u53EF\u64CD\u4F5C`
      }
    };
  }
  return { status, known: true, ...known };
}
function messageStateView(status) {
  const known = MESSAGE_STATES[status];
  if (!known) {
    return {
      status: status ?? null,
      known: false,
      label: "\u72B6\u6001\u672A\u77E5",
      order: null,
      terminal: false,
      attention: true,
      timestamp: null,
      detail: "\u8BE5\u6D88\u606F\u72B6\u6001\u4E0D\u5728\u56DB\u6001\u72B6\u6001\u673A\u5185\uFF1B\u4E0D\u63A8\u65AD\u6295\u9012\u7ED3\u679C",
      gap: { code: "message-status-unknown", status: status ?? null, message: "\u4E0D\u63A8\u65AD\u6D88\u606F\u6295\u9012\u7ED3\u679C" }
    };
  }
  return { status, known: true, ...known };
}
function messageTimeline(messages) {
  return (Array.isArray(messages) ? messages : []).map((message) => {
    const view = messageStateView(message?.status);
    const steps = MESSAGE_STATE_SEQUENCE.map((key) => {
      const info = MESSAGE_STATES[key];
      const done = view.order !== null && info.order <= view.order;
      const at = done ? message?.[info.timestamp] ?? null : null;
      return { key, label: info.label, done, at };
    });
    return {
      id: message?.id ?? null,
      summary: message?.summary ?? null,
      status: message?.status ?? null,
      statusView: view,
      steps,
      failed: message?.status === "failed",
      superseded: message?.status === "superseded",
      error: message?.error ?? null,
      createdAt: message?.createdAt ?? null
    };
  });
}
var QUESTION_STATUS_LABELS = Object.freeze({ pending: "\u5F85\u56DE\u7B54", answered: "\u5DF2\u56DE\u7B54" });
function questionCard(question) {
  const status = question?.status ?? null;
  const cardStatus = status === "pending" ? "pending" : status === "answered" ? "answered" : "unknown";
  const statusView = {
    status,
    label: QUESTION_STATUS_LABELS[status] ?? "\u72B6\u6001\u672A\u77E5",
    known: Object.hasOwn(QUESTION_STATUS_LABELS, status)
  };
  if (!statusView.known) {
    statusView.gap = { code: "question-status-unknown", status, message: "\u4E0D\u63A8\u65AD\u95EE\u9898\u56DE\u7B54\u72B6\u6001" };
  }
  return {
    id: question?.id ?? null,
    taskId: question?.taskId ?? null,
    attemptId: question?.attemptId ?? null,
    question: question?.question ?? null,
    options: Array.isArray(question?.options) ? [...question.options] : [],
    cardStatus,
    statusView,
    answerSummary: question?.answerSummary ?? null,
    answerMessageId: question?.answerMessageId ?? null,
    answeredAt: question?.answeredAt ?? null,
    answerRequest: cardStatus === "pending" ? { method: "POST", path: "/api/central-agent/follow-up", body: { taskId: question?.taskId ?? null, kind: "answer", questionId: question?.id ?? null, content: "" } } : null
  };
}
function questionCards(task) {
  const questions = Array.isArray(task?.questions) ? task.questions : [];
  const cards = questions.map(questionCard);
  return [...cards.filter((card) => card.cardStatus === "pending"), ...cards.filter((card) => card.cardStatus !== "pending")];
}
function decisionCount(summary) {
  const pendingQuestions = Number.isInteger(summary?.pendingQuestionCount) ? summary.pendingQuestionCount : 0;
  const status = describeTaskStatus(summary?.status);
  const phaseDecision = status.decision === true ? 1 : 0;
  return pendingQuestions + phaseDecision;
}
function summaryGroupLabel(summary) {
  if (nonEmptyString(summary?.workspacePath)) return summary.workspacePath;
  if (Number.isInteger(summary?.workspaceCount) && summary.workspaceCount > 1) return "\u8DE8\u5DE5\u4F5C\u533A";
  return "\u672A\u6307\u5B9A\u5DE5\u4F5C\u533A";
}
function sidebarRow(summary, activeTaskId) {
  const status = describeTaskStatus(summary?.status);
  return {
    id: summary?.id ?? null,
    title: summary?.title ?? null,
    status: summary?.status ?? null,
    phase: status.phase,
    phaseLabel: status.label,
    decisionCount: decisionCount(summary),
    attention: status.attention === true,
    active: summary?.id === activeTaskId,
    updatedAt: summary?.updatedAt ?? null,
    workspacePath: summary?.workspacePath ?? null
  };
}
function buildSidebar(tasks, { activeTaskId = null, error = null } = {}) {
  if (error) {
    return { status: "error", error: describeApiError(error), groups: [], totals: null, gaps: [] };
  }
  if (tasks === void 0 || tasks === null) {
    return { status: "loading", message: "\u6B63\u5728\u8BFB\u53D6\u4EFB\u52A1\u5217\u8868\u2026", groups: [], totals: null, gaps: [] };
  }
  if (!Array.isArray(tasks)) {
    return {
      status: "error",
      error: {
        kind: "data-gap",
        title: "\u4EFB\u52A1\u5217\u8868\u4E0D\u53EF\u7528",
        message: "\u4EFB\u52A1\u5217\u8868\u54CD\u5E94\u5F62\u72B6\u4E0D\u7B26\u5408\u9884\u671F\uFF08\u5E94\u4E3A\u6570\u7EC4\uFF09\uFF1B\u4E0D\u5C55\u793A\u5360\u4F4D\u4EFB\u52A1\u3002",
        code: "tasks-data-invalid",
        retryable: true
      },
      groups: [],
      totals: null,
      gaps: []
    };
  }
  if (tasks.length === 0) {
    return {
      status: "ready",
      empty: true,
      emptyMessage: "\u8FD8\u6CA1\u6709\u4E2D\u67A2\u4EFB\u52A1\uFF1B\u63D0\u4EA4\u4E00\u4E2A\u53EA\u8BFB\u5206\u6790\u8BF7\u6C42\u540E\u4F1A\u5728\u8FD9\u91CC\u51FA\u73B0\u3002",
      groups: [],
      totals: { taskCount: 0, decisionCount: 0, attentionCount: 0 },
      gaps: []
    };
  }
  const groups = /* @__PURE__ */ new Map();
  const gaps = [];
  for (const summary of tasks) {
    const label = summaryGroupLabel(summary);
    if (!groups.has(label)) {
      groups.set(label, {
        label,
        workspacePath: nonEmptyString(summary?.workspacePath) ? summary.workspacePath : null,
        tasks: [],
        decisionCount: 0,
        attentionCount: 0
      });
    }
    const group = groups.get(label);
    const status = describeTaskStatus(summary?.status);
    if (status.gap) gaps.push({ ...status.gap, taskId: summary?.id ?? null });
    const row = sidebarRow(summary, activeTaskId);
    group.tasks.push(row);
    group.decisionCount += row.decisionCount;
    group.attentionCount += row.attention ? 1 : 0;
  }
  const orderedGroups = [...groups.values()].map((group) => ({
    ...group,
    tasks: group.tasks.sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))
  })).sort((a, b) => {
    const rank = (group) => group.workspacePath === null ? 1 : 0;
    return rank(a) - rank(b) || a.label.localeCompare(b.label);
  });
  return {
    status: "ready",
    empty: false,
    groups: orderedGroups,
    totals: {
      taskCount: tasks.length,
      decisionCount: orderedGroups.reduce((total, group) => total + group.decisionCount, 0),
      attentionCount: orderedGroups.reduce((total, group) => total + group.attentionCount, 0)
    },
    gaps
  };
}
function buildSubmitRequest(form = {}, { taskId = null } = {}) {
  const workspace = typeof form?.workspace === "string" ? form.workspace.trim() : "";
  const description = typeof form?.description === "string" ? form.description.trim() : "";
  const errors = [];
  if (workspace === "") {
    errors.push({ field: "workspace", code: "workspace-required", message: "\u8BF7\u9009\u62E9\u6216\u8F93\u5165\u5DE5\u4F5C\u533A\u7EDD\u5BF9\u8DEF\u5F84" });
  }
  if (description === "") {
    errors.push({ field: "description", code: "description-required", message: "\u5206\u6790\u9700\u6C42\u4E0D\u80FD\u4E3A\u7A7A" });
  }
  if (errors.length > 0) return { ok: false, errors };
  const body = { workspace, description };
  if (nonEmptyString(taskId)) body.taskId = taskId.trim();
  return { ok: true, request: { method: "POST", path: "/api/central-agent/tasks", body } };
}
function clarificationView(task) {
  const clarification = task?.clarification ?? null;
  if (!clarification) return { required: false, taskId: task?.id ?? null };
  const rawCandidates = Array.isArray(clarification.candidates) ? clarification.candidates : [];
  const gaps = [];
  if (rawCandidates.length === 0) {
    gaps.push({
      code: "clarification-candidates-missing",
      message: "\u670D\u52A1\u7AEF\u8981\u6C42\u6F84\u6E05\u4F46\u6CA1\u6709\u7ED9\u51FA\u5019\u9009\u5DE5\u4F5C\u533A\uFF1B\u8BF7\u624B\u52A8\u8F93\u5165\u7EDD\u5BF9\u8DEF\u5F84\u540E\u91CD\u65B0\u63D0\u4EA4\u3002"
    });
  }
  const candidates = rawCandidates.map((path) => {
    if (!nonEmptyString(path)) return null;
    const prepared = buildSubmitRequest(
      { workspace: path, description: task?.description ?? "" },
      { taskId: task?.id ?? null }
    );
    if (!prepared.ok) {
      gaps.push({
        code: "clarification-resubmit-incomplete",
        path,
        message: "\u5019\u9009\u5DE5\u4F5C\u533A\u65E0\u6CD5\u751F\u6210\u91CD\u65B0\u63D0\u4EA4\u8BF7\u6C42\uFF08\u7F3A\u5C11\u539F\u4EFB\u52A1\u63CF\u8FF0\uFF09"
      });
      return { path, request: null };
    }
    return { path, request: prepared.request };
  }).filter(Boolean);
  return {
    required: true,
    taskId: task?.id ?? null,
    reason: clarification.reason ?? null,
    message: clarification.message ?? "\u76EE\u6807\u6216\u5F52\u5C5E\u5B58\u5728\u6B67\u4E49\uFF0C\u9700\u8981\u786E\u8BA4\u540E\u518D\u6D3E\u53D1\u3002",
    askedAt: clarification.askedAt ?? null,
    candidates,
    gaps
  };
}
function resultSummaryView(task) {
  if (!task) return { available: false, summary: null };
  const report = task.analysis?.report ?? (Array.isArray(task.reports) && task.reports.length > 0 ? task.reports.at(-1) : null);
  const latestReview = task.review ?? (Array.isArray(task.reviews) && task.reviews.length > 0 ? task.reviews.at(-1) : null);
  if (report) {
    return {
      available: true,
      reportId: report.id ?? null,
      summary: report.summary ?? null,
      findingsCount: Array.isArray(report.findings) ? report.findings.length : 0,
      evidenceCount: Array.isArray(report.evidence) ? report.evidence.length : 0,
      reviewVerdict: latestReview?.verdict ?? task.reviewVerdict ?? null,
      createdAt: report.createdAt ?? null,
      gaps: []
    };
  }
  if (task.unifiedPlan && nonEmptyString(task.unifiedPlan.summary)) {
    return {
      available: true,
      reportId: null,
      summary: task.unifiedPlan.summary,
      findingsCount: Array.isArray(task.unifiedPlan.subtasks) ? task.unifiedPlan.subtasks.length : 0,
      evidenceCount: Array.isArray(task.unifiedPlan.evidenceRefs) ? task.unifiedPlan.evidenceRefs.length : 0,
      reviewVerdict: latestReview?.verdict ?? task.reviewVerdict ?? null,
      createdAt: task.unifiedPlan.builtAt ?? null,
      gaps: []
    };
  }
  return {
    available: false,
    summary: null,
    gaps: [
      {
        code: "report-missing",
        message: "\u4EFB\u52A1\u89C6\u56FE\u6CA1\u6709\u53EF\u7528\u7684\u62A5\u544A/\u65B9\u6848\u6458\u8981\uFF1B\u4E0D\u7F16\u9020\u7ED3\u679C\u3002\u53EF\u5C55\u5F00\u8BC1\u636E\u4E86\u89E3\u7F3A\u53E3\u3002"
      }
    ]
  };
}
var IDLE_MESSAGE = "\u9009\u62E9\u5DE6\u4FA7\u4EFB\u52A1\uFF0C\u6216\u63D0\u4EA4\u65B0\u7684\u53EA\u8BFB\u5206\u6790\u8BF7\u6C42\u3002";
function mainAreaView({ taskId = null, task = null, loading = false, error = null, actionContext = {} } = {}) {
  if (error) {
    return {
      mode: "error",
      taskId,
      error: describeApiError(error),
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null
    };
  }
  if (!taskId) {
    return {
      mode: "idle",
      taskId: null,
      message: IDLE_MESSAGE,
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null
    };
  }
  if (loading) {
    return {
      mode: "loading",
      taskId,
      message: "\u6B63\u5728\u8BFB\u53D6\u4EFB\u52A1\u8BE6\u60C5\u2026",
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null
    };
  }
  if (!task) {
    return {
      mode: "error",
      taskId,
      error: {
        kind: "data-gap",
        title: "\u4EFB\u52A1\u6570\u636E\u7F3A\u5931",
        message: "\u6CA1\u6709\u53D6\u5F97\u8BE5\u4EFB\u52A1\u7684\u670D\u52A1\u7AEF\u89C6\u56FE\uFF1B\u4E0D\u5C55\u793A\u5360\u4F4D\u5185\u5BB9\u6216\u6A21\u62DF\u9636\u6BB5\u3002",
        code: "task-data-missing",
        retryable: true
      },
      gap: { code: "task-data-missing", taskId, message: "\u4E0D\u5C55\u793A\u5360\u4F4D\u5185\u5BB9\u6216\u6A21\u62DF\u9636\u6BB5\u3002" },
      stage: null,
      result: null,
      messages: [],
      questions: [],
      clarification: { required: false },
      actions: [],
      notice: null
    };
  }
  const status = describeTaskStatus(task.status);
  const stage = {
    taskId: task.id ?? taskId,
    title: task.title ?? null,
    status: task.status ?? null,
    phase: status.phase,
    label: status.label,
    attention: status.attention === true,
    known: status.known,
    gap: status.gap ?? null,
    decisionCount: decisionCount({ status: task.status, pendingQuestionCount: (task.pendingQuestions ?? []).length }),
    updatedAt: task.updatedAt ?? null
  };
  const actionView = actionAreaView(task, actionContext);
  return {
    mode: "ready",
    taskId: task.id ?? taskId,
    stage,
    result: resultSummaryView(task),
    messages: messageTimeline(task.followups),
    questions: questionCards(task),
    clarification: clarificationView(task),
    actions: actionView.actions,
    actionGaps: actionView.gaps,
    notice: null
  };
}
var ERROR_TITLES = Object.freeze({
  unavailable: "\u4E2D\u67A2\u670D\u52A1\u4E0D\u53EF\u7528",
  "not-found": "\u4EFB\u52A1\u6216\u8BB0\u5F55\u4E0D\u5B58\u5728",
  forbidden: "\u64CD\u4F5C\u672A\u83B7\u6388\u6743",
  conflict: "\u72B6\u6001\u51B2\u7A81",
  "invalid-request": "\u8BF7\u6C42\u65E0\u6548",
  "invalid-response": "\u4E2D\u67A2\u670D\u52A1\u54CD\u5E94\u65E0\u6CD5\u89E3\u6790",
  "server-error": "\u4E2D\u67A2\u670D\u52A1\u5185\u90E8\u9519\u8BEF",
  network: "\u65E0\u6CD5\u8FDE\u63A5\u4E2D\u67A2\u670D\u52A1",
  unknown: "\u4E2D\u67A2\u670D\u52A1\u8FD4\u56DE\u672A\u77E5\u72B6\u6001"
});
var DEFAULT_MESSAGES = Object.freeze({
  unavailable: "\u4E2D\u67A2\u670D\u52A1\u5C1A\u672A\u5C31\u7EEA\uFF1B\u8FD9\u4E0D\u662F\u7A7A\u6570\u636E\uFF0C\u8BF7\u6309\u9519\u8BEF\u4FE1\u606F\u6392\u67E5\u3002",
  "not-found": "\u8BF7\u6C42\u7684\u4EFB\u52A1\u6216\u8BB0\u5F55\u4E0D\u5B58\u5728\uFF1B\u672A\u5C55\u793A\u4EFB\u4F55\u66FF\u4EE3\u6570\u636E\u3002",
  forbidden: "Host \u62D2\u7EDD\u4E86\u8BE5\u64CD\u4F5C\uFF1B\u4E0D\u628A\u6A21\u578B\u6587\u672C\u6216\u5BA2\u6237\u7AEF\u72B6\u6001\u5F53\u4F5C\u6388\u6743\u3002",
  conflict: "\u4EFB\u52A1\u5F53\u524D\u72B6\u6001\u4E0D\u5141\u8BB8\u8BE5\u64CD\u4F5C\uFF1B\u8BF7\u67E5\u770B\u4EFB\u52A1\u9636\u6BB5\u4E0E\u5F85\u51B3\u7B56\u9879\u3002",
  "invalid-request": "\u8BF7\u6C42\u53C2\u6570\u4E0D\u5408\u6CD5\uFF1B\u8BF7\u68C0\u67E5\u8F93\u5165\u540E\u91CD\u8BD5\u3002",
  "server-error": "\u4E2D\u67A2\u670D\u52A1\u5904\u7406\u5931\u8D25\uFF1B\u8BF7\u67E5\u770B\u9519\u8BEF\u4FE1\u606F\uFF0C\u52FF\u628A\u5931\u8D25\u5F53\u4F5C\u6210\u529F\u3002",
  unknown: "\u65E0\u6CD5\u8BC6\u522B\u7684\u670D\u52A1\u7AEF\u54CD\u5E94\uFF1B\u4E0D\u63A8\u65AD\u7ED3\u679C\u3002"
});
function kindForStatus(status) {
  if (status === 503) return "unavailable";
  if (status === 404) return "not-found";
  if (status === 403) return "forbidden";
  if (status === 409) return "conflict";
  if (status === 400 || status === 415 || status === 422) return "invalid-request";
  if (status >= 500) return "server-error";
  return "unknown";
}
function describeApiError(reply) {
  const status = Number.isInteger(reply?.status) ? reply.status : 0;
  const body = reply?.body && typeof reply.body === "object" ? reply.body : null;
  if (status === 0) {
    const cause = reply?.transportError ? String(reply.transportError) : "\u65E0\u54CD\u5E94";
    return {
      kind: "network",
      title: ERROR_TITLES.network,
      message: `\u65E0\u6CD5\u8FDE\u63A5\u4E2D\u67A2\u670D\u52A1\uFF1A${cause}`,
      code: null,
      status: 0,
      details: null,
      retryable: true
    };
  }
  if (reply?.transportError) {
    return {
      kind: "invalid-response",
      title: ERROR_TITLES["invalid-response"],
      message: String(reply.transportError),
      code: null,
      status,
      details: null,
      retryable: true
    };
  }
  const kind = kindForStatus(status);
  const code = typeof body?.code === "string" ? body.code : null;
  let message = typeof body?.message === "string" && body.message.trim() !== "" ? body.message : null;
  if (!message) message = kind === "unknown" ? `\u4E2D\u67A2\u670D\u52A1\u8FD4\u56DE\u672A\u77E5\u72B6\u6001 ${status}\uFF08\u65E0\u9519\u8BEF\u4F53\uFF09` : DEFAULT_MESSAGES[kind];
  return {
    kind,
    title: ERROR_TITLES[kind],
    message,
    code,
    status,
    details: body?.details ?? null,
    retryable: kind === "unavailable" || kind === "network" || kind === "server-error"
  };
}
function disabledAction(id, label, description, missing, reason) {
  return { id, label, description, enabled: false, missing, reason, request: null };
}
function enabledAction(id, label, description, request) {
  return { id, label, description, enabled: true, missing: [], reason: null, request };
}
function actionSpec(id) {
  switch (id) {
    case "approve-plan":
      return { label: "\u6279\u51C6\u65B9\u6848", description: "\u6279\u51C6\u5177\u4F53\u65B9\u6848\u7248\u672C\u4E0E\u5DF2\u5217\u660E\u8303\u56F4\uFF1B\u4E0D\u4EE3\u8868\u9A8C\u6536\u6216\u96C6\u6210\u8BB8\u53EF\u3002" };
    case "start-implementation":
      return { label: "\u5F00\u59CB\u5B9E\u65BD", description: "\u786E\u8BA4\u57FA\u7EBF\u540E\u521B\u5EFA/\u590D\u7528\u4EFB\u52A1 worktree \u5E76\u8FDB\u5165\u53D7\u9650\u5B9E\u65BD\u4F1A\u8BDD\u3002" };
    case "accept-result":
      return { label: "\u9A8C\u6536\u7ED3\u679C", description: "\u8BB0\u5F55\u7528\u6237\u9A8C\u6536\uFF1B\u4EE3\u7801\u4EFB\u52A1\u4ECD\u9700\u5355\u72EC\u6279\u51C6\u96C6\u6210\u3002" };
    case "approve-integration":
      return { label: "\u6279\u51C6\u96C6\u6210", description: "\u6309\u76EE\u6807\u5206\u652F\u4E32\u884C\u5408\u5E76\u5E76\u91CD\u65B0\u9A8C\u8BC1\uFF1B\u4E0D\u542B\u63A8\u9001/\u90E8\u7F72\u3002" };
    case "stop":
      return { label: "\u505C\u6B62\u4EFB\u52A1", description: "\u5148\u7981\u6B62\u540E\u7EED\u6D3E\u53D1\uFF0C\u518D\u5C3D\u529B\u53D6\u6D88\u5E76\u6838\u5B9E\u505C\u6B62\uFF1B\u4E0D\u81EA\u52A8\u56DE\u6EDA\u3002" };
    case "verify-stop":
      return { label: "\u518D\u6B21\u6838\u5B9E\u505C\u6B62", description: "\u505C\u6B62\u8BF7\u6C42\u5DF2\u88AB\u8BB0\u5F55\uFF0C\u7EE7\u7EED\u6838\u5B9E\u53D6\u6D88\u4E0E\u6B8B\u7559\u8F93\u5165\u3002" };
    case "resume":
      return { label: "\u6062\u590D\u4EFB\u52A1", description: "\u53EA\u89E3\u9664\u505C\u6B62\u6805\u680F\uFF1B\u4E0D\u63A8\u8FDB\u505C\u6B62\u4EE3\u6B21\u3001\u4E0D\u6539\u5DF2\u6709\u6279\u51C6\u4E0E\u8BC1\u636E\u3002" };
    case "cleanup":
      return { label: "\u6E05\u7406\u73AF\u5883", description: "\u96C6\u6210\u9A8C\u8BC1\u6210\u529F\u4E14\u5B89\u5168\u6761\u4EF6\u5168\u90E8\u6EE1\u8DB3\u540E\u624D\u5220\u9664\u4EFB\u52A1 worktree \u4E0E\u5DF2\u5408\u5165\u672C\u5730\u5206\u652F\u3002" };
    case "retrospective-confirm":
      return { label: "\u786E\u8BA4\u590D\u76D8", description: "\u628A\u786E\u8BA4/\u7EA0\u6B63\u8FFD\u52A0\u5230\u4EFB\u52A1\u8BB0\u5F55\uFF1B\u4E0D\u5199 Vault/Wiki\uFF0C\u4E0D\u89E6\u53D1\u77E5\u8BC6\u7EF4\u62A4\u3002" };
    case "knowledge-maintenance":
      return { label: "\u77E5\u8BC6\u7EF4\u62A4\u8BF7\u6C42", description: "\u663E\u5F0F\u7EF4\u62A4\u8BF7\u6C42\u5165\u53E3\uFF1B\u5FC5\u987B\u6309\u771F\u5B9E\u653F\u7B56\u51C6\u5907\u8BF7\u6C42\u5185\u5BB9\uFF0C\u5BA2\u6237\u7AEF\u4E0D\u81EA\u52A8\u751F\u6210\u3002" };
    default:
      return null;
  }
}
function actionAreaView(task, context = {}) {
  if (!task?.id) return { actions: [], gaps: [{ code: "action-task-missing", message: "\u6CA1\u6709\u4EFB\u52A1\u89C6\u56FE\uFF1B\u4E0D\u663E\u793A\u52A8\u4F5C\u3002" }] };
  const statusCode = task.status ?? null;
  const status = describeTaskStatus(statusCode);
  if (!status.known) {
    return {
      actions: [],
      gaps: [{ code: "action-status-unknown", taskId: task.id, status: statusCode, message: "\u4EFB\u52A1\u72B6\u6001\u672A\u77E5\uFF1B\u4E0D\u63A8\u65AD\u53EF\u6267\u884C\u52A8\u4F5C\u3002" }]
    };
  }
  const taskId = task.id;
  const actions = [];
  const add = (id, outcome) => {
    const spec = actionSpec(id);
    actions.push(outcome.enabled ? enabledAction(id, spec.label, spec.description, outcome.request) : disabledAction(id, spec.label, spec.description, outcome.missing, outcome.reason));
  };
  if (statusCode === "reviewed" || statusCode === "plan_ready") {
    const planVersion = task.plan?.version ?? null;
    const scopeSummary = nonEmptyString(context.scopeSummary) ? context.scopeSummary.trim() : task.plan?.summary ?? task.unifiedPlan?.summary ?? null;
    const missing = [];
    if (!nonEmptyString(planVersion)) missing.push("planVersion");
    if (!nonEmptyString(context.actionId)) missing.push("actionId");
    if (missing.length > 0) {
      add("approve-plan", {
        enabled: false,
        missing,
        reason: "\u9700\u8981\u5BBF\u4E3B\u8BB0\u5F55\u7684\u7528\u6237\u52A8\u4F5C\u5F15\u7528\uFF08actionId\uFF09\u4E0E\u5F53\u524D\u65B9\u6848\u7248\u672C\uFF1B\u6A21\u578B\u6587\u672C\u6216\u5BA2\u6237\u7AEF\u72B6\u6001\u4E0D\u80FD\u4EA7\u751F\u6279\u51C6\u3002"
      });
    } else {
      const body = { taskId, planVersion, scopeSummary };
      if (body.scopeSummary === null) delete body.scopeSummary;
      body.actionId = context.actionId.trim();
      add("approve-plan", { enabled: true, request: { method: "POST", path: "/api/central-agent/approve", body } });
    }
  }
  if (statusCode === "approved") {
    const missing = [];
    if (!nonEmptyString(task.plan?.version)) missing.push("planVersion");
    if (missing.length > 0) {
      add("start-implementation", { enabled: false, missing, reason: "\u4EFB\u52A1\u6CA1\u6709\u53EF\u590D\u6838\u7684\u65B9\u6848\u7248\u672C\uFF1B\u4E0D\u731C\u6D4B\u5B9E\u65BD\u8303\u56F4\u3002" });
    } else {
      add("start-implementation", {
        enabled: true,
        request: { method: "POST", path: "/api/central-agent/implement", body: { taskId, planVersion: task.plan.version } }
      });
    }
  }
  if (statusCode === "reviewed") {
    if (!nonEmptyString(context.actionId)) {
      add("accept-result", {
        enabled: false,
        missing: ["actionId"],
        reason: "\u9A8C\u6536\u9700\u8981\u5BBF\u4E3B\u8BB0\u5F55\u7684\u7528\u6237\u52A8\u4F5C\u5F15\u7528\uFF08actionId\uFF09\uFF1B\u8C03\u7528\u53C2\u6570\u6216\u5BA2\u6237\u7AEF\u72B6\u6001\u4E0D\u80FD\u4EA7\u751F\u6388\u6743\u3002"
      });
    } else {
      add("accept-result", {
        enabled: true,
        request: {
          method: "POST",
          path: "/api/central-agent/accept",
          body: { taskId, actionId: context.actionId.trim() }
        }
      });
    }
  }
  if (statusCode === "accepted") {
    const targetBranch = nonEmptyString(context.targetBranch) ? context.targetBranch.trim() : "";
    const missing = [];
    if (!nonEmptyString(context.targetBranch)) missing.push("targetBranch");
    if (!nonEmptyString(context.actionId)) missing.push("actionId");
    if (missing.length > 0) {
      add("approve-integration", {
        enabled: false,
        missing,
        reason: "\u96C6\u6210\u6279\u51C6\u9700\u8981\u76EE\u6807\u5206\u652F\u4E0E\u5BBF\u4E3B\u8BB0\u5F55\u7684\u7528\u6237\u52A8\u4F5C\u5F15\u7528\uFF1B\u9A8C\u6536\u672C\u8EAB\u4E0D\u6784\u6210\u96C6\u6210\u8BB8\u53EF\u3002"
      });
    } else {
      const body = { taskId, targetBranch: targetBranch.trim() };
      if (nonEmptyString(context.targetCommit)) body.targetCommit = context.targetCommit.trim();
      body.actionId = context.actionId.trim();
      add("approve-integration", { enabled: true, request: { method: "POST", path: "/api/central-agent/integrate", body } });
    }
  }
  if (STOPPABLE_STATUSES.has(statusCode)) {
    const body = { taskId };
    if (nonEmptyString(context.stopReason)) body.reason = context.stopReason.trim();
    add("stop", { enabled: true, request: { method: "POST", path: "/api/central-agent/stop", body } });
  }
  if (statusCode === "stopping") {
    add("verify-stop", { enabled: true, request: { method: "POST", path: "/api/central-agent/stop-verify", body: { taskId } } });
  }
  if (statusCode === "stopped" || statusCode === "stop_failed") {
    add("resume", { enabled: true, request: { method: "POST", path: "/api/central-agent/resume", body: { taskId } } });
  }
  if (statusCode === "completed") {
    const body = { taskId };
    if (Array.isArray(context.preservedRefs) && context.preservedRefs.length > 0) body.preservedRefs = context.preservedRefs;
    add("cleanup", { enabled: true, request: { method: "POST", path: "/api/central-agent/cleanup", body } });
  }
  const retrospectiveStatus = task.retrospective?.status ?? null;
  if (retrospectiveStatus === RECOVERY_READY_RETROSPECTIVE) {
    const decision = context.retrospectiveDecision === "corrected" ? "corrected" : "confirmed";
    if (decision === "corrected") {
      const correction = typeof context.retrospectiveCorrection === "string" ? context.retrospectiveCorrection.trim() : "";
      if (correction === "") {
        add("retrospective-confirm", {
          enabled: false,
          missing: ["correction"],
          reason: "\u7EA0\u6B63\u590D\u76D8\u5FC5\u987B\u7ED9\u51FA\u7EA0\u6B63\u5185\u5BB9\uFF1B\u4E0D\u628A\u7A7A\u7EA0\u6B63\u5F53\u4F5C\u786E\u8BA4\u3002"
        });
      } else {
        add("retrospective-confirm", {
          enabled: true,
          request: {
            method: "POST",
            path: "/api/central-agent/retrospective-confirm",
            body: { taskId, decision: "corrected", correction }
          }
        });
      }
    } else {
      add("retrospective-confirm", {
        enabled: true,
        request: { method: "POST", path: "/api/central-agent/retrospective-confirm", body: { taskId, decision: "confirmed" } }
      });
    }
  }
  if (statusCode === "completed") {
    const maintenanceRequest = context.maintenanceRequest && typeof context.maintenanceRequest === "object" ? context.maintenanceRequest : null;
    if (!maintenanceRequest) {
      add("knowledge-maintenance", {
        enabled: false,
        missing: ["maintenanceRequest"],
        reason: "\u77E5\u8BC6\u7EF4\u62A4\u5FC5\u987B\u7531\u8C03\u7528\u65B9\u6309\u771F\u5B9E\u653F\u7B56\u51C6\u5907\u8BF7\u6C42\u5185\u5BB9\uFF08scope/basis/changes\uFF09\uFF1B\u5BA2\u6237\u7AEF\u4E0D\u81EA\u52A8\u751F\u6210\uFF0C\u4E5F\u4E0D\u63D0\u4F9B\u5047\u6309\u94AE\u3002"
      });
    } else {
      const body = { ...maintenanceRequest, taskId: nonEmptyString(maintenanceRequest.taskId) ? maintenanceRequest.taskId : taskId };
      add("knowledge-maintenance", {
        enabled: true,
        request: { method: "POST", path: "/api/central-agent/knowledge-maintenance", body }
      });
    }
  }
  return { actions, gaps: [] };
}
function createEvidenceDrawer(taskId = null) {
  return {
    taskId,
    open: false,
    task: null,
    recovery: null,
    sections: Object.fromEntries(EVIDENCE_SECTION_IDS.map((id) => [id, "collapsed"])),
    errors: {}
  };
}
function attachEvidenceTask(state, task) {
  return { ...state, task: task ?? null };
}
function expandEvidence(state, sectionId) {
  const section = EVIDENCE_SECTIONS[sectionId];
  if (!section) return { state, request: null, error: { code: "evidence-section-unknown", message: `\u672A\u77E5\u8BC1\u636E\u5206\u533A\uFF1A${String(sectionId)}` } };
  const current = state.sections[sectionId] ?? "collapsed";
  if (current === "ready" || current === "loading") return { state, request: null };
  if (section.source === "task") {
    if (state.task != null) {
      return { state: { ...state, open: true, sections: { ...state.sections, [sectionId]: "ready" } }, request: null };
    }
    return {
      state: { ...state, open: true, sections: { ...state.sections, [sectionId]: "loading" } },
      request: { method: "GET", path: "/api/central-agent/task", query: { taskId: state.taskId } }
    };
  }
  if (state.recovery != null) {
    return { state: { ...state, open: true, sections: { ...state.sections, [sectionId]: "ready" } }, request: null };
  }
  return {
    state: { ...state, open: true, sections: { ...state.sections, [sectionId]: "loading" } },
    request: { method: "GET", path: "/api/central-agent/recovery" }
  };
}
function applyEvidenceResult(state, sectionId, body) {
  const section = EVIDENCE_SECTIONS[sectionId];
  if (!section) return state;
  if (section.source === "task") {
    const task = body?.task ?? null;
    if (task == null) {
      return {
        ...state,
        task: null,
        sections: { ...state.sections, [sectionId]: "error" },
        errors: {
          ...state.errors,
          [sectionId]: {
            kind: "data-gap",
            title: "\u8BC1\u636E\u6570\u636E\u7F3A\u5931",
            message: "\u670D\u52A1\u7AEF\u6CA1\u6709\u8FD4\u56DE\u4EFB\u52A1\u89C6\u56FE\uFF1B\u4E0D\u5C55\u793A\u5360\u4F4D\u6216\u6A21\u62DF\u8BC1\u636E\u3002",
            code: "evidence-missing",
            retryable: true
          }
        }
      };
    }
    return { ...state, task, sections: { ...state.sections, [sectionId]: "ready" } };
  }
  const recovery = body?.recovery ?? null;
  if (recovery == null) {
    return {
      ...state,
      recovery: null,
      sections: { ...state.sections, [sectionId]: "error" },
      errors: {
        ...state.errors,
        [sectionId]: {
          kind: "data-gap",
          title: "\u8BC1\u636E\u6570\u636E\u7F3A\u5931",
          message: "\u670D\u52A1\u7AEF\u6CA1\u6709\u8FD4\u56DE\u6062\u590D\u5305\uFF1B\u4E0D\u5C55\u793A\u5360\u4F4D\u6216\u6A21\u62DF\u8BC1\u636E\u3002",
          code: "evidence-missing",
          retryable: true
        }
      }
    };
  }
  return { ...state, recovery, sections: { ...state.sections, [sectionId]: "ready" } };
}
function applyEvidenceError(state, sectionId, errorReply) {
  return {
    ...state,
    sections: { ...state.sections, [sectionId]: "error" },
    errors: { ...state.errors, [sectionId]: describeApiError(errorReply) }
  };
}
function collapseEvidence(state, sectionId) {
  return { ...state, sections: { ...state.sections, [sectionId]: "collapsed" } };
}
function recoveryOverview(recovery) {
  const pendingDecisions = Array.isArray(recovery?.pendingDecisions) ? recovery.pendingDecisions : [];
  const gaps = Array.isArray(recovery?.gaps) ? recovery.gaps : [];
  return {
    generatedAt: recovery?.generatedAt ?? null,
    activeTaskCount: recovery?.activeTaskCount ?? null,
    summary: recovery?.summary ? { ...recovery.summary } : null,
    pendingDecisionCount: pendingDecisions.length,
    pendingDecisions: pendingDecisions.map((item) => ({
      taskId: item?.taskId ?? null,
      kind: item?.kind ?? null,
      ask: item?.ask ?? null,
      actions: Array.isArray(item?.actions) ? [...item.actions] : []
    })),
    gapCount: gaps.length,
    gaps: gaps.map((gap) => ({ code: gap?.code ?? null, taskId: gap?.taskId ?? null, message: gap?.message ?? null }))
  };
}
function evidenceReadyData(state, sectionId) {
  if (sectionId === "task-detail") {
    const task = state.task;
    if (!task) return { error: missingEvidenceGap("\u4EFB\u52A1\u8BE6\u60C5\u7F13\u5B58\u7F3A\u5931") };
    return {
      taskId: task.id ?? null,
      title: task.title ?? null,
      status: task.status ?? null,
      description: task.description ?? null,
      workspace: task.workspace?.path ?? null,
      updatedAt: task.updatedAt ?? null
    };
  }
  if (sectionId === "report-summary") {
    if (!state.task) return { error: missingEvidenceGap("\u62A5\u544A\u6458\u8981\u4F9D\u8D56\u7684\u4EFB\u52A1\u89C6\u56FE\u7F3A\u5931") };
    return resultSummaryView(state.task);
  }
  if (sectionId === "review-conclusion") {
    if (!state.task) return { error: missingEvidenceGap("\u5BA1\u67E5\u7ED3\u8BBA\u4F9D\u8D56\u7684\u4EFB\u52A1\u89C6\u56FE\u7F3A\u5931") };
    const reviews = Array.isArray(state.task.reviews) ? state.task.reviews : [];
    return {
      verdict: reviews.at(-1)?.verdict ?? state.task.reviewVerdict ?? null,
      reviews: reviews.map((review) => ({
        id: review?.id ?? null,
        phase: review?.phase ?? null,
        round: review?.round ?? null,
        verdict: review?.verdict ?? null,
        summary: review?.summary ?? null,
        blockingCount: Array.isArray(review?.blocking) ? review.blocking.length : 0,
        reviewedAt: review?.reviewedAt ?? null
      }))
    };
  }
  if (!state.recovery) return { error: missingEvidenceGap("\u6062\u590D\u5305\u7F13\u5B58\u7F3A\u5931") };
  return recoveryOverview(state.recovery);
}
function evidenceSectionView(state, sectionId) {
  const section = EVIDENCE_SECTIONS[sectionId];
  if (!section) return { status: "error", error: { code: "evidence-section-unknown", message: `\u672A\u77E5\u8BC1\u636E\u5206\u533A\uFF1A${String(sectionId)}` } };
  const status = state?.sections?.[sectionId] ?? "collapsed";
  if (status === "collapsed") return { sectionId, label: section.label, status: "collapsed" };
  if (status === "loading") return { sectionId, label: section.label, status: "loading" };
  if (status === "error") {
    return {
      sectionId,
      label: section.label,
      status: "error",
      error: state?.errors?.[sectionId] ?? { kind: "unknown", title: "\u8BC1\u636E\u4E0D\u53EF\u7528", message: "\u6CA1\u6709\u53D6\u5F97\u8BC1\u636E\u6570\u636E\u3002", code: null }
    };
  }
  const data = evidenceReadyData(state, sectionId);
  if (data?.error) {
    return { sectionId, label: section.label, status: "error", error: data.error };
  }
  return { sectionId, label: section.label, status: "ready", data };
}

// src/client.js
var inject = ["slots", "layout"];
var panelId = "central-agent.hub";
var panelLabel = "\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09";
var h = import_react.createElement;
var TASKS_PATH = "/api/central-agent/tasks";
var TASK_PATH = "/api/central-agent/task";
var styles = {
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    height: "100%",
    minHeight: 0,
    padding: "20px 24px",
    fontSize: "var(--dsh-content-font-size, 14px)",
    lineHeight: 1.45,
    color: "var(--dsw-alias-label-primary)",
    background: "var(--dsw-alias-bg-base)",
    fontFamily: "inherit",
    boxSizing: "border-box"
  },
  banner: { border: "1px solid var(--dsw-alias-border-l2)", borderRadius: "12px", padding: "8px 10px", background: "var(--dsw-alias-bg-layer-1)" },
  bannerError: { borderColor: "var(--dsw-alias-state-error-primary)", background: "var(--dsw-alias-bg-layer-2)" },
  header: { display: "flex", alignItems: "center", gap: "8px" },
  title: { fontSize: "18px", fontWeight: 600, margin: 0 },
  grow: { flex: 1, minWidth: 0 },
  columns: { display: "flex", gap: "14px", flex: 1, minHeight: 0 },
  main: { display: "flex", flexDirection: "column", gap: "12px", flex: 1, minWidth: 0, maxWidth: "880px", overflow: "auto" },
  sidebar: { width: "288px", minWidth: "232px", overflow: "auto", background: "var(--dsw-alias-bg-layer-1)", borderRadius: "12px", padding: "12px" },
  evidence: { width: "340px", minWidth: "260px", overflow: "auto", background: "var(--dsw-alias-bg-layer-1)", borderRadius: "12px", padding: "12px" },
  card: { border: "1px solid var(--dsw-alias-border-l1)", borderRadius: "12px", padding: "12px 14px", background: "var(--dsw-alias-card-fill)", boxShadow: "var(--dsw-elevation-soft)" },
  row: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  muted: { color: "var(--dsw-alias-label-secondary)", fontSize: "12.5px" },
  input: { border: "1px solid var(--dsw-alias-border-l2)", borderRadius: "8px", padding: "7px 9px", fontSize: "var(--dsh-content-font-size, 14px)", minWidth: 0 },
  textarea: { border: "1px solid var(--dsw-alias-border-l2)", borderRadius: "8px", padding: "8px 9px", fontSize: "var(--dsh-content-font-size, 14px)", width: "100%", boxSizing: "border-box", minHeight: "48px" },
  button: { border: "1px solid var(--dsw-alias-border-l2)", borderRadius: "8px", padding: "6px 12px", background: "var(--dsw-alias-bg-layer-1)", cursor: "pointer", fontSize: "12.5px" },
  buttonPrimary: { borderColor: "var(--dsw-alias-state-business-primary)", background: "var(--dsw-alias-state-business-primary)", color: "var(--dsw-alias-label-on-color)", fontWeight: 600 },
  buttonDisabled: { cursor: "not-allowed", opacity: 0.55 },
  badge: { display: "inline-block", minWidth: "18px", padding: "0 5px", borderRadius: "9px", background: "var(--dsw-alias-state-business-primary)", color: "var(--dsw-alias-label-on-color)", fontSize: "11px", textAlign: "center" },
  badgeAttention: { background: "var(--dsw-alias-state-error-primary)" },
  taskRow: { display: "block", width: "100%", textAlign: "left", border: "1px solid transparent", borderRadius: "8px", padding: "7px 8px", background: "transparent", cursor: "pointer", fontSize: "12.5px" },
  taskRowActive: { borderColor: "var(--dsw-alias-button-primary-fill)", background: "var(--dsw-alias-interactive-bg-active)" },
  list: { margin: 0, paddingLeft: "18px" },
  sectionTitle: { fontSize: "13px", fontWeight: 600, margin: "2px 0 6px" },
  pre: { margin: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", fontSize: "12.5px" }
};
var errorStyle = { ...styles.banner, ...styles.bannerError };
var PANEL_CSS = `
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] { box-sizing: border-box; }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] button { color: var(--dsw-alias-label-primary); transition: background 120ms ease, border-color 120ms ease; }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] button:not(:disabled):hover { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l3); }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] button:not(:disabled):active { background: var(--dsw-alias-interactive-bg-active); }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] button:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--dsw-alias-state-business-primary); }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] input { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] input:focus { outline: none; border-color: var(--dsw-alias-border-selected); }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] ::-webkit-scrollbar { width: 8px; height: 8px; }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] ::-webkit-scrollbar-thumb { background: var(--dsw-alias-scrollbar-hover-l1); border-radius: 8px; }
section[aria-label="\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"] ::-webkit-scrollbar-track { background: transparent; }
`;
function Btn({ disabled, primary, onClick, children, title }) {
  const style = {
    ...styles.button,
    ...primary ? styles.buttonPrimary : null,
    ...disabled ? styles.buttonDisabled : null
  };
  return h("button", { type: "button", style, disabled, onClick, title }, children);
}
function Notice({ notice }) {
  if (!notice) return null;
  if (notice.error) {
    return h("div", { role: "alert", style: errorStyle }, `${notice.error.title}\uFF1A${notice.error.message}`);
  }
  return h("div", { role: "status", style: styles.banner }, notice.message);
}
function Field({ label, children }) {
  return h("label", { style: { display: "flex", flexDirection: "column", gap: "2px", flex: 1, minWidth: "160px" } }, h("span", { style: styles.muted }, label), children);
}
function GapList({ gaps }) {
  if (!Array.isArray(gaps) || gaps.length === 0) return null;
  return h(
    "ul",
    { style: { ...styles.list, color: "var(--dsw-alias-label-secondary)", fontSize: "12.5px" } },
    gaps.map((gap, index) => h("li", { key: `${gap.code ?? "gap"}-${index}` }, `${gap.code ?? "\u7F3A\u53E3"}\uFF1A${gap.message ?? ""}`))
  );
}
function MessageTimeline({ messages }) {
  if (!Array.isArray(messages) || messages.length === 0) {
    return h("p", { style: styles.muted }, "\u8FD8\u6CA1\u6709\u8865\u5145\u6D88\u606F\u3002\u53D1\u9001\u540E\u4F1A\u6309 saved \u2192 admitted \u2192 seen \u2192 processed \u663E\u793A\u6295\u9012\u8BC1\u636E\u3002");
  }
  return h(
    "div",
    { style: { display: "flex", flexDirection: "column", gap: "6px" } },
    messages.map(
      (message) => h(
        "div",
        { key: message.id, style: styles.card },
        h(
          "div",
          { style: styles.row },
          h("strong", null, message.statusView.label),
          h("span", { style: styles.muted }, message.summary ?? "\uFF08\u65E0\u6458\u8981\uFF09")
        ),
        h(
          "div",
          { style: { ...styles.row, marginTop: "4px" } },
          message.steps.map(
            (step) => h(
              "span",
              {
                key: step.key,
                style: {
                  ...styles.muted,
                  color: step.done ? "var(--dsw-alias-state-done-primary)" : "var(--dsw-alias-label-tertiary)",
                  textDecoration: step.done ? "none" : "none"
                },
                title: step.at ?? ""
              },
              `${step.done ? "\u25CF" : "\u25CB"} ${step.label}`
            )
          )
        ),
        message.statusView.detail ? h("p", { style: styles.muted }, message.statusView.detail) : null,
        message.error ? h("p", { style: { ...styles.muted, color: "var(--dsw-alias-state-error-primary)" } }, `${message.error.code ?? "\u9519\u8BEF"}\uFF1A${message.error.message ?? ""}`) : null
      )
    )
  );
}
function QuestionCard({ card }) {
  const isPending = card.cardStatus === "pending";
  return h(
    "div",
    { style: styles.card },
    h("div", { style: styles.row }, h("strong", null, card.question ?? "\uFF08\u95EE\u9898\u5185\u5BB9\u7F3A\u5931\uFF09"), h("span", { style: styles.muted }, card.statusView.label)),
    isPending ? h("p", { style: styles.muted }, "\u8BF7\u5728\u300C\u4E2D\u67A2\u300D\u5BF9\u8BDD\u4E2D\u56DE\u7B54\u8BE5\u95EE\u9898\uFF1B\u672C\u9875\u4EC5\u53EA\u8BFB\u5C55\u793A\u8BE5\u95EE\u9898\uFF0C\u4E0D\u63D0\u4F9B\u56DE\u7B54\u5165\u53E3\u3002") : h(
      "p",
      { style: styles.muted },
      `\u5DF2\u56DE\u7B54${card.answerSummary ? `\uFF1A${card.answerSummary}` : ""}${card.answeredAt ? `\uFF08${card.answeredAt}\uFF09` : ""}`
    )
  );
}
var SAFE_ACTION_IDS = /* @__PURE__ */ new Set(["stop", "verify-stop"]);
function ActionArea({ actions, actionContext, onContextChange, onRun, busy }) {
  const safeActions = Array.isArray(actions) ? actions.filter((action) => SAFE_ACTION_IDS.has(action.id)) : [];
  if (safeActions.length === 0) return null;
  return h(
    "div",
    { style: styles.card },
    h("div", { style: styles.sectionTitle }, "\u5B89\u5168\u52A8\u4F5C"),
    h(
      "p",
      { style: styles.muted },
      "\u4EC5\u4FDD\u7559\u505C\u6B62\u4E0E\u505C\u6B62\u6838\u5B9E\u3002\u65B0\u5EFA\u3001\u65B9\u6848\u6279\u51C6\u3001\u5F00\u59CB\u5B9E\u65BD\u4E0E\u9A8C\u6536\u8BF7\u4F7F\u7528\u300C\u4E2D\u67A2\u300D\u5BF9\u8BDD\uFF08\u5F00\u59CB\u5B9E\u65BD\u4E0E\u9A8C\u6536\u5747\u9700\u72EC\u7ACB\u786E\u8BA4\u5361\uFF09\uFF1B\u96C6\u6210\u5C1A\u672A\u63A5\u901A\u3002\u672C\u9875\u9762\u4E0D\u63D0\u4F9B\u8FD9\u4E9B\u5165\u53E3\uFF0C\u4E5F\u4E0D\u63A5\u53D7 actionId\u3002"
    ),
    h(
      "div",
      { style: { ...styles.row, marginTop: "6px" } },
      h(Field, {
        label: "\u505C\u6B62\u539F\u56E0\uFF08\u53EF\u9009\uFF09",
        children: h("input", {
          style: styles.input,
          value: actionContext.stopReason,
          placeholder: "\u4F8B\u5982\uFF1A\u5148\u505C\u4E00\u4E0B\uFF0C\u4FDD\u7559\u73B0\u72B6",
          onChange: (event) => onContextChange({ ...actionContext, stopReason: event.target.value })
        })
      })
    ),
    h(
      "div",
      { style: { ...styles.row, marginTop: "6px" } },
      safeActions.map(
        (action) => h(
          "span",
          { key: action.id, style: { display: "inline-flex", flexDirection: "column", gap: "2px", alignItems: "flex-start" } },
          h(
            Btn,
            {
              primary: action.enabled && action.id !== "stop",
              disabled: busy || !action.enabled,
              onClick: () => onRun(action),
              title: action.reason ?? action.description
            },
            action.label
          ),
          action.enabled ? h("span", { style: styles.muted }, action.description) : h("span", { style: { ...styles.muted, color: "var(--dsw-alias-label-secondary)", maxWidth: "220px" } }, `\u4E0D\u53EF\u7528\uFF1A${action.reason}`)
        )
      )
    )
  );
}
function EvidenceDrawer({ evidence, onToggle }) {
  return h(
    "aside",
    { style: styles.evidence, "aria-label": "\u8BC1\u636E\u62BD\u5C49" },
    h("div", { style: styles.row }, h("h3", { style: styles.title }, "\u8BC1\u636E"), h("span", { style: styles.muted }, evidence.taskId ? `\u4EFB\u52A1 ${evidence.taskId}` : "\u672A\u9009\u62E9\u4EFB\u52A1")),
    h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "6px", marginTop: "6px" } },
      EVIDENCE_SECTION_IDS.map((sectionId) => {
        const section = evidenceSectionView(evidence, sectionId);
        const expanded = section.status !== "collapsed";
        return h(
          "div",
          { key: sectionId, style: styles.card },
          h("div", { style: styles.row }, h("strong", null, section.label), h(Btn, { onClick: () => onToggle(sectionId) }, expanded ? "\u6298\u53E0" : "\u5C55\u5F00")),
          section.status === "loading" ? h("p", { style: styles.muted }, "\u6B63\u5728\u6309\u9700\u8BFB\u53D6\u2026") : null,
          section.status === "error" ? h("p", { role: "alert", style: { ...styles.muted, color: "var(--dsw-alias-state-error-primary)" } }, `${section.error.title}\uFF1A${section.error.message}`) : null,
          section.status === "ready" ? h(EvidenceBody, { section }) : null
        );
      })
    )
  );
}
function EvidenceBody({ section }) {
  const data = section.data ?? {};
  if (section.sectionId === "task-detail") {
    return h(
      "div",
      { style: styles.muted },
      h("div", null, `\u6807\u9898\uFF1A${data.title ?? "\u672A\u77E5"}`),
      h("div", null, `\u72B6\u6001\uFF1A${data.status ?? "\u672A\u77E5"}`),
      h("div", null, `\u5DE5\u4F5C\u533A\uFF1A${data.workspace ?? "\u672A\u8BB0\u5F55"}`),
      h("p", { style: styles.pre }, data.description ?? "\uFF08\u6CA1\u6709\u63CF\u8FF0\uFF09")
    );
  }
  if (section.sectionId === "report-summary") {
    return h(
      "div",
      { style: styles.muted },
      data.available ? h("div", null, h("p", { style: styles.pre }, data.summary ?? ""), h("div", null, `\u53D1\u73B0 ${data.findingsCount} \u6761 \xB7 \u8BC1\u636E ${data.evidenceCount} \u6761 \xB7 \u5BA1\u67E5 ${data.reviewVerdict ?? "\u65E0\u7ED3\u8BBA"}`)) : h("div", null, h("p", null, "\u62A5\u544A\u6458\u8981\u4E0D\u53EF\u7528\u3002"), h(GapList, { gaps: data.gaps }))
    );
  }
  if (section.sectionId === "review-conclusion") {
    return h(
      "div",
      { style: styles.muted },
      (data.reviews ?? []).length === 0 ? h("p", null, "\u6CA1\u6709\u5BA1\u67E5\u8BB0\u5F55\u3002") : data.reviews.map(
        (review) => h("div", { key: review.id, style: { marginBottom: "6px" } }, h("div", null, `${review.verdict ?? "\u672A\u77E5\u7ED3\u8BBA"}\uFF08${review.phase ?? "\u9636\u6BB5\u672A\u77E5"}${review.round ? ` \xB7 \u7B2C ${review.round} \u8F6E` : ""}\uFF09`), h("p", { style: styles.pre }, review.summary ?? ""))
      )
    );
  }
  return h(
    "div",
    { style: styles.muted },
    h("div", null, `\u751F\u6210\u65F6\u95F4\uFF1A${data.generatedAt ?? "\u672A\u77E5"}`),
    h("div", null, `\u5F85\u51B3\u7B56\u9879\uFF1A${data.pendingDecisionCount ?? 0} \xB7 \u8BB0\u5F55\u7F3A\u53E3\uFF1A${data.gapCount ?? 0}`),
    (data.pendingDecisions ?? []).map((item, index) => h("p", { key: `${item.taskId ?? "task"}-${index}`, style: styles.pre }, `${item.kind ?? "\u672A\u77E5"}\uFF1A${item.ask ?? ""}`)),
    h(GapList, { gaps: data.gaps })
  );
}
function CentralAgentPanel({ transport }) {
  const [send] = (0, import_react.useState)(() => transport ?? createTransport());
  const alive = (0, import_react.useRef)(true);
  (0, import_react.useEffect)(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const [tasksState, setTasksState] = (0, import_react.useState)({ status: "loading" });
  const [activeTaskId, setActiveTaskId] = (0, import_react.useState)(null);
  const [taskState, setTaskState] = (0, import_react.useState)({ status: "idle" });
  const [evidence, setEvidence] = (0, import_react.useState)(() => createEvidenceDrawer(null));
  const [notice, setNotice] = (0, import_react.useState)(null);
  const [busy, setBusy] = (0, import_react.useState)(false);
  const [actionContext, setActionContext] = (0, import_react.useState)({ stopReason: "" });
  const refreshTasks = (0, import_react.useCallback)(async () => {
    setTasksState({ status: "loading" });
    const reply = await send({ method: "GET", path: TASKS_PATH });
    if (!alive.current) return;
    if (reply.ok && Array.isArray(reply.body?.tasks)) {
      setTasksState({ status: "ready", tasks: reply.body.tasks });
    } else if (reply.ok) {
      setTasksState({ status: "error", reply: { status: 200, transportError: "\u4EFB\u52A1\u5217\u8868\u54CD\u5E94\u7F3A\u5C11 tasks \u6570\u7EC4" } });
    } else {
      setTasksState({ status: "error", reply });
    }
  }, [send]);
  const loadTask = (0, import_react.useCallback)(
    async (taskId) => {
      setTaskState({ status: "loading", taskId });
      setEvidence(createEvidenceDrawer(taskId));
      const reply = await send({ method: "GET", path: TASK_PATH, query: { taskId } });
      if (!alive.current) return;
      if (reply.ok) {
        const task2 = reply.body?.task ?? null;
        setTaskState({ status: "ready", taskId, task: task2 });
        setEvidence((previous) => attachEvidenceTask(previous, task2));
      } else {
        setTaskState({ status: "error", taskId, reply });
        setEvidence((previous) => applyEvidenceError(attachEvidenceTask(previous, null), "task-detail", reply));
      }
    },
    [send]
  );
  (0, import_react.useEffect)(() => {
    void refreshTasks();
  }, [refreshTasks]);
  const selectTask = (0, import_react.useCallback)(
    (taskId) => {
      setActiveTaskId(taskId);
      void loadTask(taskId);
    },
    [loadTask]
  );
  const applyTaskFromBody = (0, import_react.useCallback)(
    (body) => {
      const task2 = body?.task ?? null;
      if (task2?.id) {
        setTaskState({ status: "ready", taskId: task2.id, task: task2 });
        setEvidence((previous) => attachEvidenceTask(previous, task2));
      }
      void refreshTasks();
    },
    [refreshTasks]
  );
  const onRunAction = (0, import_react.useCallback)(
    async (action) => {
      if (!action?.request) return;
      setBusy(true);
      setNotice(null);
      try {
        const reply = await send(action.request);
        if (!alive.current) return;
        if (!reply.ok) {
          setNotice({ level: "error", error: describeApiError(reply) });
          return;
        }
        setNotice({ level: "info", message: `${action.label}\uFF1A\u8BF7\u6C42\u5DF2\u88AB\u4E2D\u67A2\u63A5\u53D7\uFF1B\u8BF7\u67E5\u770B\u4EFB\u52A1\u9636\u6BB5\u4E0E\u8BC1\u636E\u3002` });
        if (reply.body?.task?.id) applyTaskFromBody({ task: reply.body.task });
        else if (activeTaskId) await loadTask(activeTaskId);
        else void refreshTasks();
      } finally {
        if (alive.current) setBusy(false);
      }
    },
    [activeTaskId, applyTaskFromBody, loadTask, refreshTasks, send]
  );
  const onToggleEvidence = (0, import_react.useCallback)(
    async (sectionId) => {
      const current = evidence.sections[sectionId];
      if (current === "loading") return;
      if (current === "ready") {
        setEvidence((previous) => collapseEvidence(previous, sectionId));
        return;
      }
      const expanded = expandEvidence(evidence, sectionId);
      setEvidence(expanded.state);
      if (!expanded.request) return;
      const reply = await send(expanded.request);
      if (!alive.current) return;
      if (reply.ok) setEvidence((previous) => applyEvidenceResult(previous, sectionId, reply.body ?? {}));
      else setEvidence((previous) => applyEvidenceError(previous, sectionId, reply));
    },
    [evidence, send]
  );
  const sidebarTasks = tasksState.status === "ready" ? tasksState.tasks : void 0;
  const sidebar = buildSidebar(sidebarTasks, {
    activeTaskId,
    error: tasksState.status === "error" ? tasksState.reply : null
  });
  const task = taskState.status === "ready" ? taskState.task : null;
  const main = mainAreaView({
    taskId: activeTaskId,
    task,
    loading: taskState.status === "loading",
    error: taskState.status === "error" ? taskState.reply : null,
    actionContext
  });
  const actions = task ? actionAreaView(task, actionContext).actions : [];
  const stageLabel = main.stage?.label ?? null;
  return h(
    "section",
    { style: styles.root, "aria-label": "\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09" },
    h("style", null, PANEL_CSS),
    h(
      "header",
      { style: styles.header },
      h("h2", { style: styles.title }, "\u4EFB\u52A1\u9762\u677F\uFF08\u8F85\u52A9\uFF09"),
      activeTaskId ? h("span", { style: styles.muted }, `\u5F53\u524D\u4EFB\u52A1\uFF1A${activeTaskId}${stageLabel ? ` \xB7 ${stageLabel}` : ""}`) : h("span", { style: styles.muted }, "\u8F85\u52A9\u67E5\u770B\u4EFB\u52A1\u4E0E\u8BC1\u636E\uFF1B\u65E5\u5E38\u5728\u300C\u4E2D\u67A2\u300D\u5BF9\u8BDD\u64CD\u4F5C\uFF0C\u672C\u9875\u4EC5\u4FDD\u7559\u505C\u6B62\u4E0E\u505C\u6B62\u6838\u5B9E"),
      h("span", { style: styles.grow }),
      h(Btn, { disabled: busy, onClick: () => void refreshTasks() }, "\u5237\u65B0\u4EFB\u52A1")
    ),
    h(
      "div",
      { role: "note", style: { ...styles.banner, borderColor: "var(--dsw-alias-state-business-primary)" } },
      h("strong", null, "\u65E5\u5E38\u8BF7\u5728\u300C\u4E2D\u67A2\u300D\u5BF9\u8BDD\u4E2D\u64CD\u4F5C\u3002"),
      h("span", { style: styles.muted }, " \u4EFB\u52A1\u4E0E\u8BC1\u636E\u8F85\u52A9\u67E5\u770B\uFF1B\u4EC5\u4FDD\u7559\u505C\u6B62\u4E0E\u505C\u6B62\u6838\u5B9E\uFF0C\u4E0D\u63D0\u4F9B\u65B0\u5EFA\u3001\u6279\u51C6\u6216\u5B9E\u65BD\u5165\u53E3\u3002\u65B0\u5EFA\u4F1A\u8BDD\u65F6\u5728\u5DE5\u4F5C\u533A\u65C1\u9009\u62E9\u300C\u4E2D\u67A2\u300D\u9884\u8BBE\uFF0C\u5728\u5BF9\u8BDD\u4E2D\u63D0\u9700\u6C42\u3001\u67E5\u8FDB\u5EA6\u6216\u8BF7\u6C42\u65B9\u6848\u6279\u51C6\u3002")
    ),
    h(Notice, { notice }),
    h(
      "div",
      { style: styles.columns },
      h(
        "main",
        { style: styles.main },
        main.mode === "idle" ? h(
          "div",
          { style: styles.card },
          h("div", { style: styles.sectionTitle }, "\u8FD8\u6CA1\u6709\u9009\u4E2D\u4EFB\u52A1"),
          h("p", { style: styles.muted }, main.message),
          h(
            "ul",
            { style: { ...styles.list, marginTop: "6px" } },
            h("li", { style: styles.muted }, "\u65E5\u5E38\u64CD\u4F5C\u8BF7\u65B0\u5EFA\u4F1A\u8BDD\u5E76\u5728\u5DE5\u4F5C\u533A\u65C1\u9009\u62E9\u300C\u4E2D\u67A2\u300D\u9884\u8BBE\uFF0C\u5728\u5BF9\u8BDD\u4E2D\u63D0\u9700\u6C42\u3001\u67E5\u8FDB\u5EA6\u3001\u505C\u6B62\u4EFB\u52A1\u6216\u8BF7\u6C42\u65B9\u6848\u6279\u51C6\u3002"),
            h("li", { style: styles.muted }, "\u672C\u9875\u9762\u7528\u4E8E\u8F85\u52A9\u67E5\u770B\u4EFB\u52A1\u9636\u6BB5\u3001\u5F85\u51B3\u7B56\u9879\u3001\u7ED3\u679C\u6458\u8981\u4E0E\u6309\u9700\u5C55\u5F00\u7684\u8BC1\u636E\uFF1B\u4EC5\u4FDD\u7559\u505C\u6B62\u4E0E\u505C\u6B62\u6838\u5B9E\u3002"),
            h("li", { style: styles.muted }, "\u65B0\u5EFA\u3001\u65B9\u6848\u6279\u51C6\u3001\u5F00\u59CB\u5B9E\u65BD\u4E0E\u9A8C\u6536\u8BF7\u4F7F\u7528\u300C\u4E2D\u67A2\u300D\u5BF9\u8BDD\uFF08\u5F00\u59CB\u5B9E\u65BD\u4E0E\u9A8C\u6536\u5747\u9700\u72EC\u7ACB\u786E\u8BA4\u5361\uFF09\uFF1B\u96C6\u6210\u5C1A\u672A\u63A5\u901A\u3002")
          )
        ) : null,
        main.mode === "loading" ? h("p", { role: "status", style: styles.muted }, main.message) : null,
        main.mode === "error" ? h("div", { role: "alert", style: errorStyle }, h("strong", null, main.error.title), h("p", { style: styles.pre }, main.error.message), main.gap ? h("p", { style: styles.muted }, `\u7F3A\u53E3\uFF1A${main.gap.code}`) : null) : null,
        main.mode === "ready" ? h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "8px" } },
          h(
            "div",
            { style: styles.card },
            h("div", { style: styles.row }, h("strong", null, main.stage.title ?? main.taskId), main.stage.attention ? h("span", { style: { ...styles.badge, ...styles.badgeAttention } }, "\u9700\u5173\u6CE8") : null),
            h("p", { style: styles.muted }, `\u9636\u6BB5\uFF1A${main.stage.label}${main.stage.known ? "" : "\uFF08\u72B6\u6001\u672A\u77E5\uFF09"} \xB7 \u5F85\u51B3\u7B56 ${main.stage.decisionCount}`),
            h(GapList, { gaps: main.stage.gap ? [main.stage.gap] : [] })
          ),
          h(
            "div",
            { style: styles.card },
            h("div", { style: styles.sectionTitle }, "\u7ED3\u679C\u6458\u8981"),
            main.result.available ? h("div", null, h("p", { style: styles.pre }, main.result.summary ?? ""), h("p", { style: styles.muted }, `\u53D1\u73B0 ${main.result.findingsCount} \u6761 \xB7 \u8BC1\u636E ${main.result.evidenceCount} \u6761 \xB7 \u5BA1\u67E5 ${main.result.reviewVerdict ?? "\u65E0\u7ED3\u8BBA"}`)) : h("div", null, h("p", { style: styles.muted }, "\u6CA1\u6709\u53EF\u7528\u6458\u8981\u3002"), h(GapList, { gaps: main.result.gaps }))
          ),
          main.questions.length > 0 ? h(
            "div",
            { style: styles.card },
            h("div", { style: styles.sectionTitle }, "\u6267\u884C\u4F1A\u8BDD\u63D0\u95EE"),
            main.questions.map(
              (card) => h(QuestionCard, { key: card.id, card })
            )
          ) : null,
          h(
            "div",
            { style: styles.card },
            h("div", { style: styles.sectionTitle }, "\u6D88\u606F\u4E0E\u8BC1\u636E\uFF08\u53EA\u8BFB\uFF09"),
            h(MessageTimeline, { messages: main.messages })
          ),
          h(ActionArea, { actions, actionContext, busy, onContextChange: setActionContext, onRun: (action) => void onRunAction(action) })
        ) : null
      ),
      h(
        "nav",
        { style: styles.sidebar, "aria-label": "\u4EFB\u52A1\u4FA7\u680F" },
        h("div", { style: styles.row }, h("h3", { style: styles.title }, "\u4EFB\u52A1"), sidebar.totals ? h("span", { style: styles.muted }, `${sidebar.totals.taskCount} \u4E2A \xB7 \u5F85\u51B3\u7B56 ${sidebar.totals.decisionCount}`) : null),
        sidebar.status === "loading" ? h("p", { role: "status", style: styles.muted }, sidebar.message) : null,
        sidebar.status === "error" ? h("p", { role: "alert", style: styles.muted }, "\u65E0\u6CD5\u8BFB\u53D6\u4EFB\u52A1\u5217\u8868\uFF1A" + sidebar.error.message) : null,
        sidebar.status === "ready" && sidebar.empty ? h("p", { style: styles.muted }, sidebar.emptyMessage) : null,
        sidebar.status === "ready" ? sidebar.groups.map(
          (group) => h(
            "div",
            { key: group.label, style: { marginTop: "8px" } },
            h("div", { style: styles.row }, h("strong", { style: styles.sectionTitle }, group.label), group.decisionCount > 0 ? h("span", { style: styles.badge }, String(group.decisionCount)) : null),
            group.tasks.map(
              (row) => h(
                "button",
                {
                  key: row.id,
                  type: "button",
                  style: { ...styles.taskRow, ...row.active ? styles.taskRowActive : null },
                  onClick: () => selectTask(row.id)
                },
                h("div", { style: styles.row }, h("span", { style: styles.grow }, row.title ?? row.id), row.attention ? h("span", { style: { ...styles.badge, ...styles.badgeAttention } }, "!") : null),
                h("div", { style: styles.muted }, `${row.phaseLabel}${row.decisionCount > 0 ? ` \xB7 \u5F85\u51B3\u7B56 ${row.decisionCount}` : ""}`)
              )
            )
          )
        ) : null,
        h(GapList, { gaps: sidebar.gaps })
      ),
      task ? h(EvidenceDrawer, { evidence, onToggle: (sectionId) => void onToggleEvidence(sectionId) }) : null
    )
  );
}
function apply(ctx) {
  ctx.effect(function* registerCentralAgentSurfaces() {
    yield ctx.slots.inject(
      "main",
      () => ctx.slots.register({ name: "main", key: panelId, inject: () => ({ transport: createTransport() }) }, CentralAgentPanel)
    );
    yield ctx.slots.inject(
      "sidebar.panellist",
      () => ctx.slots.register(
        { name: "sidebar.panellist", id: panelId, order: 40, label: () => panelLabel },
        () => h("span", { "aria-hidden": "true" }, "\u67A2")
      )
    );
  }, "central-agent client panel");
}
return module.exports;}});
