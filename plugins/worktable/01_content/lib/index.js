// src/index.ts
import { execFile } from "node:child_process";

// src/framework/web-bridge.mjs
import { randomUUID as randomUUID3 } from "node:crypto";

// src/framework/web-policy.mjs
function websiteEntry(value, hostOrigin) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error("\u7F51\u9875\u5165\u53E3\u5FC5\u987B\u662F\u5B8C\u6574\u7684 http/https \u5730\u5740\u3002");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.searchParams.has("token")) throw new Error("\u7F51\u9875\u5165\u53E3\u4E0D\u80FD\u5305\u542B\u51ED\u636E\u3001DSH\u4EE4\u724C\u6216\u6D3B\u52A8\u5185\u5BB9\u534F\u8BAE\u3002");
  if (hostOrigin && url.hostname === new URL(hostOrigin).hostname) throw new Error("\u7F51\u9875\u4E0D\u80FD\u4F7F\u7528DSH\u540C\u4E3B\u673A\u540D\u7684\u4E0D\u540C\u7AEF\u53E3\uFF0CCookie\u4E0D\u6309\u7AEF\u53E3\u9694\u79BB\u3002\u8BF7\u4F7F\u7528\u4E0D\u540C\u4E3B\u673A\u540D\uFF0C\u4F8B\u5982DSH\u4E3A127.0.0.1\u65F6\u7F51\u7AD9\u7528localhost\uFF1B\u539FURL\u914D\u7F6E\u4FDD\u7559\u3002");
  return url.href;
}
function controlledWebsiteEntry(value, hostOrigin) {
  const href = websiteEntry(value, hostOrigin);
  if (new URL(href).hostname === new URL(hostOrigin).hostname) throw new Error("\u53D7\u63A7\u7F51\u7AD9\u5FC5\u987B\u4F7F\u7528\u4E0D\u540C\u7684\u4E3B\u673A\u540D\uFF1B\u540C\u4E3B\u673A\u7684\u4E0D\u540C\u7AEF\u53E3\u4ECD\u4F1A\u5171\u4EABCookie\u3002");
  return href;
}

// src/framework/applications.mjs
import { AsyncLocalStorage as AsyncLocalStorage2 } from "node:async_hooks";

// src/framework/composition-schema.mjs
import { isAbsolute } from "node:path";
var CompositionError = class extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
};
var fail = (message) => {
  throw new CompositionError("invalid-recipe", message);
};
var id = (value) => typeof value === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(value);
var externalId = (value) => typeof value === "string" && /^[a-z][a-z0-9.-]{0,79}$/.test(value);
var text = (value) => typeof value === "string" && value.trim().length > 0 && value.length <= 4096;
var MODULE_TYPES = Object.freeze(["website", "custom", "conversation", "animation", "resources", "statistics", "list", "detail", "filter"]);
function normalizeRecipe(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || !text(input.title) || typeof input.version !== "string" || !/^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(input.version) || !["vertical", "grid", "split"].includes(input.layout) || !Array.isArray(input.pages) || !input.pages.length || input.pages.length > 24) fail("\u8BF7\u586B\u5199\u540D\u79F0\u3001\u6570\u5B57\u7248\u672C\u3001\u5E03\u5C40\u548C\u9875\u9762\u3002");
  const recipe = structuredClone(input), pages = /* @__PURE__ */ new Set(), modules = /* @__PURE__ */ new Set();
  for (const page of recipe.pages) {
    if (!page || !id(page.id) || pages.has(page.id) || !text(page.title) || !Array.isArray(page.modules) || page.modules.length > 32) fail("\u9875\u9762\u6807\u8BC6\u3001\u540D\u79F0\u6216\u6A21\u5757\u65E0\u6548\u3002");
    pages.add(page.id);
    for (const module of page.modules) {
      if (!module || !id(module.id) || modules.has(module.id) || !MODULE_TYPES.includes(module.type) || module.config !== void 0 && (!module.config || typeof module.config !== "object" || Array.isArray(module.config))) fail("\u6A21\u5757\u6807\u8BC6\u5FC5\u987B\u552F\u4E00\uFF0C\u4E14\u7C7B\u578B\u4E0E\u914D\u7F6E\u6709\u6548\u3002");
      modules.add(module.id);
    }
  }
  for (const name2 of ["connections", "roles"]) {
    recipe[name2] ??= [];
    if (!Array.isArray(recipe[name2]) || recipe[name2].length > 32) fail("\u6570\u636E\u6216\u89D2\u8272\u5F15\u7528\u65E0\u6548\u3002");
  }
  const connections = /* @__PURE__ */ new Set();
  for (const ref of recipe.connections) {
    if (!ref || !id(ref.id) || connections.has(ref.id) || !text(ref.viewId) || !externalId(ref.resourceId) || Object.keys(ref).some((key2) => !["id", "viewId", "resourceId"].includes(key2))) fail("\u6570\u636E\u8FDE\u63A5\u5FC5\u987B\u660E\u786E\u6765\u6E90\u89C6\u56FE\u548C\u53EA\u8BFB\u8D44\u6E90\u3002");
    connections.add(ref.id);
  }
  const roles = /* @__PURE__ */ new Set();
  for (const role of recipe.roles) {
    if (!role || !id(role.id) || roles.has(role.id) || !text(role.title) || !role.agent || !["managed", "application"].includes(role.agent.source) || !externalId(role.agent.id) || role.agent.kind !== "agent" || !role.creation || typeof role.creation.cwd !== "string" || !isAbsolute(role.creation.cwd)) fail("\u89D2\u8272\u5FC5\u987B\u660E\u786EAgent\u6765\u6E90\u3002");
    roles.add(role.id);
  }
  for (const page of recipe.pages) for (const module of page.modules) {
    if (module.connectionId !== void 0 && !connections.has(module.connectionId) || module.roleId !== void 0 && !roles.has(module.roleId)) fail("\u6A21\u5757\u5F15\u7528\u4E86\u4E0D\u5B58\u5728\u7684\u6570\u636E\u6216\u89D2\u8272\u3002");
  }
  if (JSON.stringify(recipe).length > 196608) fail("\u7EC4\u5408\u5E94\u7528\u914D\u7F6E\u8FC7\u5927\u3002");
  return recipe;
}
function compositionDefinition(row) {
  const recipe = row.running;
  return { id: row.appId, title: recipe.title, version: recipe.version, kind: "deep", protocolVersion: 1, composition: true, views: recipe.pages.map((page, index) => ({ id: index === 0 ? "page" : "page." + page.id, title: page.title })) };
}
function validateCompositions(rows) {
  if (!Array.isArray(rows)) throw Error("compositions");
  const ids = /* @__PURE__ */ new Set();
  for (const row of rows) {
    if (!id(row.appId) || ids.has(row.appId) || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.owner !== "worktable-compositions") throw Error("composition identity");
    ids.add(row.appId);
    normalizeRecipe(row.draft);
    if (row.running) normalizeRecipe(row.running);
  }
}

// src/framework/generated-bindings.mjs
var slot = (row, instanceId, pageId, moduleId) => row.instanceId === instanceId && row.pageId === pageId && row.moduleId === moduleId;
function generatedSlot(data, instanceId, pageId, moduleId) {
  return data.generatedBindings?.find((row) => slot(row, instanceId, pageId, moduleId));
}
function putGeneratedDraft(data, target, value) {
  data.generatedBindings ??= [];
  let row = generatedSlot(data, target.instanceId, target.pageId, target.moduleId);
  if (!row) {
    row = { appId: target.appId, instanceId: target.instanceId, pageId: target.pageId, moduleId: target.moduleId };
    data.generatedBindings.push(row);
  }
  row.draft = { ...value };
}
var current = (recipe, row) => recipe.pages.find((page) => page.id === row.pageId)?.modules.find((module) => module.id === row.moduleId);
function pendingGenerated(data, appId, instanceId, recipe) {
  return (data.generatedBindings ?? []).filter((row) => row.appId === appId && row.instanceId === instanceId && row.draft && current(recipe, row)?.type === "custom" && current(recipe, row).config?.managedGeneration === true && JSON.stringify(row.draft) !== JSON.stringify(row.active));
}
function publishGenerated(data, appId, instanceId, recipe) {
  for (const row of pendingGenerated(data, appId, instanceId, recipe)) row.active = { ...row.draft };
}
function validateGenerated(rows, data) {
  if (!Array.isArray(rows)) throw Error("Invalid generated bindings");
  const seen = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const key2 = JSON.stringify([row.instanceId, row.pageId, row.moduleId]);
    if (seen.has(key2) || !data.instances.some((instance) => instance.id === row.instanceId && instance.appId === row.appId) || !data.compositions?.some((app) => app.appId === row.appId) || ![row.pageId, row.moduleId].every((value) => typeof value === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(value)) || !row.draft) throw Error("Invalid generated slot");
    seen.add(key2);
    for (const value of [row.draft, row.active].filter(Boolean)) if (typeof value.generationId !== "string" || !value.generationId || value.generationId.length > 200 || typeof value.artifactSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.artifactSha256) || typeof value.structureSha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.structureSha256)) throw Error("Invalid generated reference");
  }
}

// src/framework/composition-state.mjs
var fail2 = (code, message, status = 409) => {
  throw new CompositionError(code, message, status);
};
function presentationContext(data, viewId) {
  const view = data.views.find((row) => row.id === viewId), instance = data.instances.find((row) => row.id === view?.instanceId), composition = data.compositions?.find((row) => row.appId === instance?.appId && row.running);
  if (!view || !instance || !composition) fail2("composition-view-required", "\u8BF7\u4ECE\u5DF2\u767B\u8BB0\u7684\u7EC4\u5408\u5E94\u7528\u89C6\u56FE\u8BBF\u95EE\u72B6\u6001\u3002", 403);
  if (!compositionDefinition(composition).views.some((row) => row.id === view.type)) fail2("view-unavailable", "\u6B64\u9875\u9762\u5DF2\u79FB\u9664\uFF0C\u539F\u89C6\u56FE\u8BB0\u5F55\u4FDD\u7559\u3002");
  return { view, instance, composition };
}
function presentationScope(recipe, scopeId) {
  return recipe.pages.some((page) => page.modules.some((module) => (module.connectionId ?? module.id) === scopeId));
}
function cleanPresentation(input) {
  const { filters, selectedId } = input;
  if (!filters || typeof filters !== "object" || Array.isArray(filters) || Object.keys(filters).length > 32 || Object.entries(filters).some(([key2, value]) => !/^\w[\w.-]{0,63}$/.test(key2) || ["__proto__", "constructor", "prototype"].includes(key2) || typeof value !== "string" || value.length > 500) || selectedId !== null && (typeof selectedId !== "string" || selectedId.length > 1024)) fail2("invalid-state", "\u7B5B\u9009\u6216\u9009\u4E2D\u8BB0\u5F55\u65E0\u6548\u3002", 400);
  return { filters: structuredClone(filters), selectedId };
}
function validatePresentationStates(rows, data) {
  if (!Array.isArray(rows)) throw Error("presentation states");
  const ids = /* @__PURE__ */ new Set();
  for (const row of rows) {
    if (ids.has(row.instanceId) || !data.instances.some((instance) => instance.id === row.instanceId) || !Number.isSafeInteger(row.revision) || row.revision < 1 || !row.scopes || typeof row.scopes !== "object" || Array.isArray(row.scopes) || Object.keys(row.scopes).length > 768) throw Error("presentation identity");
    ids.add(row.instanceId);
    for (const [key2, value] of Object.entries(row.scopes)) {
      if (!/^[a-z][a-z0-9.-]{0,63}$/.test(key2)) throw Error("presentation scope");
      cleanPresentation(value);
    }
  }
}

// src/framework/state-schema.mjs
var expect = (value) => {
  if (!value) throw Error("invalid state");
};
var text2 = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096;
var id2 = (value) => typeof value === "string" && /^[a-z][a-z0-9.-]{0,79}$/.test(value);
var revision = (value) => Number.isSafeInteger(value) && value >= 1;
var unique = (rows, key2) => {
  expect(Array.isArray(rows));
  const ids = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const value = key2(row);
    expect(text2(value) && !ids.has(value));
    ids.add(value);
  }
  return ids;
};
function applicationSchema(data) {
  return data.provisions?.length ? 5 : data.presentationStates?.length ? 4 : data.compositions?.length ? 3 : (data.lifecycle ?? []).some((row) => !row.enabled) ? 2 : 1;
}
function applicationState(data) {
  const policies = data.lifecycle ?? [];
  unique(policies, (row) => row.appId);
  for (const row of policies) expect(id2(row.appId) && typeof row.enabled === "boolean" && revision(row.revision));
  validateCompositions(data.compositions ?? []);
  expect(data.schema === applicationSchema(data));
  unique(data.applications, (row) => row.id);
  const instances = unique(data.instances, (row) => row.id);
  unique(data.views, (row) => row.id);
  validatePresentationStates(data.presentationStates ?? [], data);
  validateGenerated(data.generatedBindings ?? [], data);
  const reserved = data.deepApplicationIds ?? [];
  expect(Array.isArray(reserved) && new Set(reserved).size === reserved.length && reserved.every(id2));
  for (const row of data.applications) {
    expect(id2(row.id) && row.kind === "web" && row.protocolVersion === 1 && text2(row.title) && text2(row.version) && typeof row.url === "string");
    const url = new URL(row.url);
    expect(["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !reserved.includes(row.id));
  }
  for (const row of data.compositions ?? []) expect(!reserved.includes(row.appId) && !data.applications.some((app) => app.id === row.appId));
  for (const row of data.instances) expect(id2(row.appId) && (row.projectId === null || text2(row.projectId)) && revision(row.revision) && Number.isFinite(row.createdAt) && Number.isFinite(row.lastOpenedAt));
  for (const row of data.views) expect(instances.has(row.instanceId) && id2(row.type));
  const provisions = data.provisions ?? [];
  unique(provisions, (row) => row.kind + ":" + row.id);
  for (const row of provisions) {
    expect(["instance", "view", "instance-admission"].includes(row.kind) && text2(row.operationId));
    if (row.kind === "instance-admission") expect(["pending", "ready"].includes(row.state) && provisions.some((other) => other.kind === "instance" && other.id === row.id && other.operationId === row.operationId));
    expect((row.kind === "view" ? data.views : data.instances).some((target) => target.id === row.id));
  }
}
function resourceState(data) {
  unique(data.connections, (row) => row.id);
  const active = /* @__PURE__ */ new Set();
  for (const row of data.connections) {
    expect(id2(row.ownerAppId) && id2(row.consumerAppId) && text2(row.ownerInstanceId) && text2(row.consumerInstanceId) && row.ownerInstanceId !== row.consumerInstanceId && id2(row.resourceId) && revision(row.revision) && ["active", "revoked"].includes(row.status) && Array.isArray(row.allowedActions) && row.allowedActions.includes("read") && row.allowedActions.every(id2));
    if (row.status === "active") {
      const key2 = JSON.stringify([row.consumerInstanceId, row.resourceId]);
      expect(!active.has(key2));
      active.add(key2);
    }
  }
}
function roleState(data) {
  unique(data.bindings, (row) => row.key);
  const sessions = /* @__PURE__ */ new Set();
  for (const row of data.bindings) {
    expect(text2(row.instanceId) && id2(row.appId) && id2(row.roleId) && row.key === JSON.stringify([row.instanceId, row.roleId]) && text2(row.sessionId) && revision(row.revision) && ["intent", "ready"].includes(row.phase) && (row.creationAttempt === void 0 || ["not-started", "started"].includes(row.creationAttempt)) && Array.isArray(row.previousSessionIds) && row.previousSessionIds.every(text2) && row.creation && text2(row.creation.cwd) && text2(row.presetId) && row.agent?.kind === "agent");
    for (const sessionId of [row.sessionId, ...row.previousSessionIds]) {
      expect(!sessions.has(sessionId));
      sessions.add(sessionId);
    }
  }
  const sources = /* @__PURE__ */ new Set();
  for (const row of data.bindings) {
    if (row.adoption !== void 0) {
      const receipt = row.adoption, key2 = JSON.stringify([row.appId, receipt.sourceKey]);
      expect(data.schema === 3 && text2(receipt.sourceKey) && text2(receipt.sourceRevision) && /^[a-f0-9]{64}$/.test(receipt.sourceFingerprint) && /^[a-f0-9]{64}$/.test(receipt.fingerprint) && revision(receipt.bindingRevision) && receipt.bindingRevision <= row.revision && !sources.has(key2) && typeof row.selectedPreset === "boolean");
      sources.add(key2);
    }
    if (row.historicalSessions !== void 0) {
      expect(data.schema === 3 && Array.isArray(row.historicalSessions));
      unique(row.historicalSessions, (item) => item.sessionId);
      for (const item of row.historicalSessions) expect(row.previousSessionIds.includes(item.sessionId) && text2(item.presetId) && text2(item.creation?.cwd));
    }
  }
  unique(data.capabilities, (row) => JSON.stringify([row.kind, row.id]));
  for (const row of data.capabilities) expect(["agent", "skill"].includes(row.kind) && id2(row.id) && row.source === "managed" && text2(row.title) && typeof row.content === "string" && revision(row.revision) && typeof row.enabled === "boolean" && typeof row.userInvocable === "boolean" && typeof row.modelInvocable === "boolean" && Array.isArray(row.skillIds ?? []) && (row.kind === "agent" ? text2(row.presetId) : text2(row.provider)));
  if (data.tasks !== void 0) {
    unique(data.tasks, (row) => row.id);
    for (const row of data.tasks) {
      expect(text2(row.instanceId) && text2(row.sessionId) && revision(row.revision) && text2(row.source?.viewId) && Array.isArray(row.contexts) && ["prepared", "discarded", "submitting", "accepted", "unknown", "failed"].includes(row.status));
      if (row.preparation) {
        expect(text2(row.preparation.id));
        if (row.preparation.ownerAppId) expect(data.schema === 4 && row.preparation.ownerAppId === row.appId && id2(row.preparation.kind) && text2(row.preparation.ownerVersion));
        else expect([2, 4].includes(data.schema) && row.preparation.kind === "module-generation");
      }
      if (row.ownerRejection !== void 0) expect(data.schema === 4 && row.status === "failed" && ["pending", "done"].includes(row.ownerRejection));
      if (row.ownerFinalization !== void 0) expect(data.schema === 4 && row.status === "accepted" && ["pending", "done"].includes(row.ownerFinalization));
      if (["submitting", "accepted", "unknown", "failed"].includes(row.status)) expect(text2(row.requestId));
      else expect(typeof row.text === "string" && id2(row.roleId) && id2(row.appId) && revision(row.bindingRevision) && revision(row.instanceRevision));
      for (const context of row.contexts) expect(text2(context.id) && typeof context.text === "string" && text2(context.title) && typeof context.fingerprint === "string" && id2(context.reference?.resourceId) && text2(context.metadata?.ownerInstanceId));
    }
  }
}

// src/framework/admission.mjs
import { AsyncLocalStorage } from "node:async_hooks";
var AdmissionGate = class {
  constructor() {
    this.tail = Promise.resolve();
    this.scope = new AsyncLocalStorage();
  }
  detached(operation) {
    return this.scope.exit(operation);
  }
  run(operation) {
    const inherited = this.scope.getStore();
    if (inherited?.gate === this && inherited.active) return Promise.resolve().then(operation);
    const token = { gate: this, active: true };
    const task = this.tail.catch(() => {
    }).then(() => this.scope.run(token, async () => {
      try {
        return await operation();
      } finally {
        token.active = false;
      }
    }));
    this.tail = task.catch(() => {
    });
    return task;
  }
};

// src/framework/persistence.mjs
import { mkdir, open, readFile, rename, unlink, rmdir, realpath, lstat } from "node:fs/promises";
import { dirname, basename, join, resolve } from "node:path";
import { randomUUID, createHash } from "node:crypto";
var PersistenceError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = code === "owner-conflict" ? 409 : 503;
  }
};
var failure = (code, message) => new PersistenceError(code, message);
var hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
var alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw failure("owner-unavailable", "\u65E0\u6CD5\u9A8C\u8BC1\u5B58\u50A8\u6240\u6709\u8005\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\uFF1B\u8BF7\u5148\u68C0\u67E5\u5DF2\u6709Host\u3002");
  }
};
async function lockRecord(path) {
  const info = await lstat(path);
  const value = JSON.parse(await readFile(info.isDirectory() ? join(path, "owner.json") : path, "utf8"));
  if (!Number.isSafeInteger(value.pid) || value.pid < 1 || info.isDirectory() && (value.schema !== 1 || typeof value.token !== "string")) throw failure("owner-unavailable", "\u9501\u8BB0\u5F55\u65E0\u6CD5\u9A8C\u8BC1\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\uFF1B\u8BF7\u68C0\u67E5\u9501\u5E76\u786E\u8BA4\u5DF2\u6709Host\u5DF2\u5173\u95ED\u3002");
  return { value, directory: info.isDirectory() };
}
async function createLock(path, record) {
  await mkdir(path);
  let handle;
  try {
    handle = await open(join(path, "owner.json"), "wx");
    await handle.writeFile(JSON.stringify(record));
    await handle.sync();
    await handle.close();
    handle = null;
  } catch (error) {
    await handle?.close().catch(() => {
    });
    await unlink(join(path, "owner.json")).catch(() => {
    });
    await rmdir(path).catch(() => {
    });
    throw error;
  }
}
async function releaseLock(path, record) {
  const current2 = await lockRecord(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!current2) return;
  if (!current2.directory || current2.value.token !== record.token) throw failure("owner-lost", "\u5B58\u50A8\u9501\u5DF2\u5C5E\u4E8E\u53E6\u4E00\u4EE3\u6240\u6709\u8005\uFF0C\u62D2\u7EDD\u5220\u9664\u6216\u7EE7\u7EED\u5199\u5165\u3002");
  const released = path + ".released-" + record.token;
  try {
    await rename(path, released);
  } catch {
    throw failure("owner-release-failed", "\u6240\u6709\u8005\u91CA\u653E\u5931\u8D25\uFF0C\u9501\u8BB0\u5F55\u4FDD\u7559\uFF1B\u8BF7\u68C0\u67E5\u5B58\u50A8\u540E\u91CD\u65B0\u542F\u52A8\u3002");
  }
  await unlink(join(released, "owner.json")).catch(() => {
  });
  await rmdir(released).catch(() => {
  });
}
async function retireDeadLock(lock, current2, recovery, recoveryRecord) {
  const stale = lock + ".stale-" + randomUUID(), delays = [10, 25, 50];
  for (let attempt = 0; ; attempt++) {
    const gate = await lockRecord(recovery), observed = await lockRecord(lock);
    if (!gate.directory || gate.value.token !== recoveryRecord.token || gate.value.pid !== recoveryRecord.pid || observed.directory !== current2.directory || observed.value.pid !== current2.value.pid || observed.value.token !== current2.value.token) throw failure("owner-lost", "\u6062\u590D\u671F\u95F4\u9501\u8EAB\u4EFD\u5DF2\u53D8\u5316\uFF0C\u62D2\u7EDD\u79FB\u52A8\u53E6\u4E00\u4EE3\u9501\u3002");
    if (alive(observed.value.pid)) throw failure("owner-conflict", "\u6062\u590D\u671F\u95F4\u5DF2\u6709Host\u6240\u6709\u8005\uFF0C\u62D2\u7EDD\u79FB\u52A8\u5176\u9501\u3002");
    try {
      await rename(lock, stale);
      return;
    } catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EBUSY"].includes(error.code) || attempt >= delays.length) throw error;
      await new Promise((resolve3) => setTimeout(resolve3, delays[attempt]));
    }
  }
}
var FileOwner = class _FileOwner {
  static async acquire(file) {
    await mkdir(dirname(file), { recursive: true });
    let canonical;
    try {
      canonical = await realpath(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const info = await lstat(file).catch((e) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
      if (info?.isSymbolicLink()) throw failure("storage-unavailable", "\u5B58\u50A8\u8DEF\u5F84\u94FE\u63A5\u4E0D\u53EF\u89E3\u6790\uFF0C\u8BF7\u6062\u590D\u539F\u6587\u4EF6\u3002");
      canonical = join(await realpath(dirname(file)), basename(file));
    }
    const lock = canonical + ".lock", record = { schema: 1, pid: process.pid, token: randomUUID() };
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await createLock(lock, record);
        return new _FileOwner(canonical, lock, record);
      } catch (error) {
        if (error.code !== "EEXIST") throw error;
      }
      let old;
      try {
        old = await lockRecord(lock);
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw failure("owner-unavailable", "\u9501\u8BB0\u5F55\u4E0D\u53EF\u9A8C\u8BC1\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\uFF1B\u8BF7\u786E\u8BA4\u65E7Host\u5DF2\u5173\u95ED\u540E\u6062\u590D\u6709\u6548\u9501\u3002");
      }
      if (alive(old.value.pid)) throw failure("owner-conflict", "\u6B64\u6301\u4E45\u8DEF\u5F84\u5DF2\u6709Host\u6240\u6709\u8005\uFF0C\u8BF7\u5148\u5173\u95ED\u53E6\u4E00\u4E2AHost\u3002");
      const recovery = lock + ".recovery", recoveryRecord = { schema: 1, pid: process.pid, token: randomUUID() };
      try {
        await createLock(recovery, recoveryRecord);
      } catch (error) {
        if (error.code === "EEXIST") throw failure("owner-recovery-blocked", "\u53E6\u4E00\u6062\u590D\u64CD\u4F5C\u6301\u6709\u56DE\u6536\u95E8\u95E9\uFF0C\u8BF7\u6838\u5BF9\u540E\u91CD\u8BD5\uFF1B\u4E0D\u4F1A\u5220\u9664\u5B83\u7684\u9501\u3002");
        throw error;
      }
      try {
        const current2 = await lockRecord(lock).catch((error) => {
          if (error.code === "ENOENT") return null;
          throw error;
        });
        if (current2 && alive(current2.value.pid)) throw failure("owner-conflict", "\u6B64\u6301\u4E45\u8DEF\u5F84\u5DF2\u6709Host\u6240\u6709\u8005\uFF0C\u8BF7\u5148\u5173\u95ED\u53E6\u4E00\u4E2AHost\u3002");
        if (current2) await retireDeadLock(lock, current2, recovery, recoveryRecord);
      } finally {
        await releaseLock(recovery, recoveryRecord);
      }
    }
    throw failure("owner-conflict", "\u5B58\u50A8\u6240\u6709\u6743\u6B63\u5728\u53D8\u5316\uFF0C\u8BF7\u68C0\u67E5\u5DF2\u6709Host\u5E76\u91CD\u8BD5\u3002");
  }
  constructor(file, lock, record) {
    Object.assign(this, { file, lock, record });
    this.closed = false;
    this.closePromise = null;
  }
  async assert() {
    if (this.closed) throw failure("unavailable", "\u5B58\u50A8\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002");
    const current2 = await lockRecord(this.lock);
    if (!current2.directory || current2.value.token !== this.record.token) throw failure("owner-lost", "\u5B58\u50A8\u9501\u5DF2\u66F4\u65B0\uFF0C\u5DF2\u62D2\u7EDD\u65E7\u6240\u6709\u8005\u5199\u5165\u3002");
  }
  close() {
    if (!this.closePromise) {
      this.closed = true;
      this.closePromise = releaseLock(this.lock, this.record);
    }
    return this.closePromise;
  }
};
var ProfileFileStore = class {
  constructor(file, initial, validate2, schemas = [1]) {
    Object.assign(this, { file, initial, validate: validate2, schemas });
    this.owner = null;
    this.readyPromise = null;
    this.closed = false;
    this.closePromise = null;
    this.versions = /* @__PURE__ */ new WeakMap();
  }
  async ready() {
    if (this.closed) throw failure("unavailable", "\u72B6\u6001\u6240\u6709\u8005\u5DF2\u5173\u95ED\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u5E94\u7528\u3002");
    if (!this.readyPromise) {
      const pending = this.initialize();
      this.readyPromise = pending;
      pending.catch(() => {
        if (this.readyPromise === pending) this.readyPromise = null;
      });
    }
    return this.readyPromise;
  }
  async initialize() {
    let owner;
    try {
      owner = await FileOwner.acquire(this.file);
      this.owner = owner;
      this.file = owner.file;
      const marker = this.file + ".initialized";
      let marked = false;
      try {
        const value = JSON.parse(await readFile(marker, "utf8"));
        if (value.schema !== 1) throw Error();
        marked = true;
      } catch (error) {
        if (error.code !== "ENOENT") throw failure("storage-invalid", "\u5B58\u50A8\u521D\u59CB\u5316\u6807\u8BB0\u65E0\u6548\uFF0C\u539F\u72B6\u6001\u4FDD\u7559\uFF0C\u8BF7\u6062\u590D\u6709\u6548\u6807\u8BB0\u3002");
      }
      try {
        await this.load();
      } catch (error) {
        if (error.code !== "state-absent") throw error;
        if (marked) throw failure("storage-missing", "\u5DF2\u521D\u59CB\u5316\u7684\u72B6\u6001\u6587\u4EF6\u7F3A\u5931\uFF1B\u4E0D\u4F1A\u521B\u5EFA\u7A7A\u5B9E\u4F8B\uFF0C\u8BF7\u6062\u590D\u539F\u6587\u4EF6\u540E\u91CD\u8BD5\u3002");
        await this.atomic(this.initial());
      }
      if (!marked) await this.publishMarker(marker);
    } catch (error) {
      await owner?.close().catch(() => {
      });
      if (this.owner === owner) this.owner = null;
      if (error instanceof PersistenceError) throw error;
      throw failure("storage-unavailable", "\u72B6\u6001\u65E0\u6CD5\u8BFB\u53D6\u6216\u5EFA\u7ACB\u6240\u6709\u6743\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\uFF0C\u8BF7\u68C0\u67E5\u5B58\u50A8\u540E\u91CD\u8BD5\u3002");
    }
  }
  async publishMarker(marker) {
    const temporary = marker + "." + randomUUID() + ".tmp";
    let handle;
    try {
      handle = await open(temporary, "wx");
      await handle.writeFile(JSON.stringify({ schema: 1 }));
      await handle.sync();
      await handle.close();
      handle = null;
      await this.owner.assert();
      await rename(temporary, marker);
      if (process.platform !== "win32") {
        const directory = await open(dirname(marker), "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } finally {
      await handle?.close().catch(() => {
      });
      await unlink(temporary).catch(() => {
      });
    }
  }
  async load() {
    let bytes;
    try {
      bytes = await readFile(this.file);
    } catch (error) {
      if (error.code === "ENOENT") throw failure("state-absent", "\u72B6\u6001\u6587\u4EF6\u7F3A\u5931\u3002");
      throw failure("storage-unavailable", "\u72B6\u6001\u65E0\u6CD5\u8BFB\u53D6\uFF0C\u539F\u8BB0\u5F55\u4FDD\u7559\u3002");
    }
    let data;
    try {
      data = JSON.parse(bytes.toString("utf8"));
    } catch {
      throw failure("storage-invalid", "\u72B6\u6001\u5185\u5BB9\u635F\u574F\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\uFF1B\u8BF7\u6062\u590D\u6709\u6548\u526F\u672C\u540E\u91CD\u8BD5\u3002");
    }
    if (!this.schemas.includes(data?.schema)) throw failure("schema-incompatible", "\u72B6\u6001\u7248\u672C\u4E0D\u53D7\u652F\u6301\uFF0C\u5DF2\u505C\u6B62\u76F8\u5173\u5199\u5165\u5E76\u4FDD\u7559\u539F\u6587\u4EF6\u3002");
    try {
      this.validate(data);
    } catch {
      throw failure("storage-invalid", "\u72B6\u6001\u5B57\u6BB5\u6216\u5173\u8054\u65E0\u6548\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\uFF1B\u8BF7\u6062\u590D\u6709\u6548\u526F\u672C\u540E\u91CD\u8BD5\u3002");
    }
    this.versions.set(data, hash(bytes));
    return data;
  }
  async read() {
    await this.ready();
    await this.owner.assert();
    try {
      return await this.load();
    } catch (error) {
      if (error.code === "state-absent") throw failure("storage-missing", "\u5DF2\u521D\u59CB\u5316\u72B6\u6001\u6587\u4EF6\u7F3A\u5931\uFF0C\u8BF7\u6062\u590D\u539F\u6587\u4EF6\u540E\u91CD\u8BD5\u3002");
      throw error;
    }
  }
  async write(data) {
    await this.ready();
    await this.owner.assert();
    this.validate(data);
    const expected = this.versions.get(data);
    const current2 = await this.load();
    if (!expected || this.versions.get(current2) !== expected) throw failure("storage-conflict", "\u72B6\u6001\u5DF2\u7531\u5176\u4ED6\u64CD\u4F5C\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\uFF0C\u672A\u8986\u76D6\u8F83\u65B0\u8BB0\u5F55\u3002");
    await this.atomic(data);
  }
  async atomic(data) {
    const temporary = this.file + "." + randomUUID() + ".tmp";
    let handle, published = false;
    const bytes = JSON.stringify(data, null, 2);
    try {
      handle = await open(temporary, "wx");
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = null;
      await this.owner.assert();
      await rename(temporary, this.file);
      published = true;
      if (process.platform !== "win32") {
        const directory = await open(dirname(this.file), "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
      this.versions.set(data, hash(bytes));
    } catch (error) {
      if (error instanceof PersistenceError) throw error;
      throw failure(published ? "storage-uncertain" : "storage-unavailable", published ? "\u72B6\u6001\u53D1\u5E03\u540E\u8010\u4E45\u7ED3\u679C\u672A\u786E\u8BA4\uFF0C\u8BF7\u5237\u65B0\u6838\u5BF9\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u653E\u3002" : "\u72B6\u6001\u672A\u4FDD\u5B58\uFF0C\u539F\u8BB0\u5F55\u4FDD\u7559\uFF0C\u8BF7\u68C0\u67E5\u5B58\u50A8\u540E\u91CD\u8BD5\u3002");
    } finally {
      await handle?.close().catch(() => {
      });
      await unlink(temporary).catch(() => {
      });
    }
  }
  close() {
    if (!this.closePromise) {
      this.closed = true;
      this.closePromise = (async () => {
        await this.readyPromise?.catch(() => {
        });
        await this.owner?.close();
      })();
    }
    return this.closePromise;
  }
};

// src/framework/applications.mjs
import { randomUUID as randomUUID2 } from "node:crypto";
var ApplicationError = class extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
};
function projectScope(value, required = false) {
  if ((value === null || value === void 0) && !required) return null;
  if (typeof value !== "string" || !value.trim()) throw new ApplicationError("invalid-project", "\u9879\u76EE\u4F5C\u7528\u57DF\u65E0\u6548\uFF0C\u8BF7\u9009\u62E9\u9879\u76EE\u6216\u660E\u786E\u672A\u5F52\u5C5E\u3002");
  return value;
}
function nextUse(data) {
  return data.instances.reduce((time, item) => Math.max(time, item.lastOpenedAt + 1), Date.now());
}
var ApplicationDirectory = class {
  provisionContext = new AsyncLocalStorage2();
  /** Trusted backend scope only; browser IDs never confer this authority. */
  async withProvision(operationId, operation) {
    this.provisionIdentity(operationId, operationId);
    const token = { operationId, active: true, contributions: new Map(this.contributions) };
    try {
      return await this.provisionContext.run(token, operation);
    } finally {
      token.active = false;
    }
  }
  async assertInstanceReady(instanceId, allowProvision = false) {
    await this.pending;
    const data = await this.read(), instance = this.instance(data, instanceId);
    const receipt = data.provisions?.find((row) => row.kind === "instance-admission" && row.id === instanceId);
    if (receipt?.state === "ready" || !receipt && !data.provisions?.some((row) => row.kind === "instance" && row.id === instanceId)) return;
    const token = this.provisionContext.getStore();
    if (allowProvision && token?.active && token.operationId === (receipt ?? data.provisions.find((row) => row.kind === "instance" && row.id === instanceId)).operationId && token.contributions.get(instance.appId) === this.contributions.get(instance.appId) && this.contributions.has(instance.appId)) return;
    throw new ApplicationError("instance-not-ready", "\u5B9E\u4F8B\u63A5\u7BA1\u5C1A\u672A\u5B8C\u6210\uFF1B\u8BF7\u7531\u539F\u5E94\u7528\u660E\u786E\u6062\u590D\u540C\u4E00\u64CD\u4F5C\u3002", 409);
  }
  completeProvision(instanceId, operationId) {
    return this.change((data) => {
      const instance = this.instance(data, instanceId);
      this.application(data, instance.appId);
      const token = this.provisionContext.getStore();
      if (!token?.active || token.operationId !== operationId || !this.contributions.has(instance.appId) || token.contributions.get(instance.appId) !== this.contributions.get(instance.appId)) throw new ApplicationError("provision-authority-expired", "Trusted provisioning scope expired.", 409);
      const receipt = data.provisions?.find((row) => row.kind === "instance-admission" && row.id === instanceId);
      if (!receipt || receipt.operationId !== operationId) throw new ApplicationError("provision-conflict", "\u63A5\u7BA1\u64CD\u4F5C\u8EAB\u4EFD\u4E0D\u5339\u914D\u3002", 409);
      receipt.state = "ready";
      return instance;
    });
  }
  constructor(file, options = {}) {
    this.gate = options.gate ?? new AdmissionGate();
    this.file = file;
    this.hostOrigin = options.hostOrigin;
    this.pending = Promise.resolve();
    this.contributions = /* @__PURE__ */ new Map();
    this.closing = false;
    this.store = new ProfileFileStore(file, () => ({ schema: 1, applications: [], instances: [], views: [] }), applicationState, [1, 2, 3, 4, 5]);
  }
  setReadinessGuard(guard) {
    if (typeof guard !== "function") throw new TypeError("Readiness guard required");
    this.readinessGuard = guard;
    return () => {
      if (this.readinessGuard === guard) this.readinessGuard = null;
    };
  }
  async read() {
    if (this.closing) throw new ApplicationError("unavailable", "\u5E94\u7528\u72B6\u6001\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503);
    return this.store.read();
  }
  close() {
    if (!this.closePromise) {
      this.closing = true;
      this.closePromise = this.gate.run(async () => {
        await this.pending;
        await this.store.close();
      });
    }
    return this.closePromise;
  }
  change(operation, committed = () => {
  }) {
    if (this.closing) return Promise.reject(new ApplicationError("unavailable", "\u5E94\u7528\u72B6\u6001\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503));
    return this.gate.run(() => {
      if (this.closing) throw new ApplicationError("unavailable", "\u5E94\u7528\u72B6\u6001\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503);
      return this.changeWithin(operation, committed);
    });
  }
  async changeWithin(operation, committed = () => {
  }) {
    const result = this.pending.then(async () => {
      const data = await this.read();
      const value = operation(data);
      data.schema = applicationSchema(data);
      await this.store.write(data);
      committed(value);
      return structuredClone(value);
    });
    this.pending = result.catch(() => {
    });
    return result;
  }
  /** Trusted plugin-only registration; disposer never deletes durable instances or views. */
  async contribute(definition) {
    if (definition?.protocolVersion !== 1) throw new ApplicationError("protocol-incompatible", "\u5E94\u7528\u534F\u8BAE\u7248\u672C\u4E0D\u517C\u5BB9\u3002");
    if (definition.kind !== "deep" || typeof definition.id !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(definition.id) || typeof definition.title !== "string" || !definition.title.trim() || typeof definition.version !== "string" || !definition.version.trim() || !Array.isArray(definition.views) || !definition.views.length || definition.views.length > 32) throw new ApplicationError("invalid-definition", "\u6DF1\u5EA6\u5E94\u7528\u5B9A\u4E49\u65E0\u6548\u3002");
    const ids = /* @__PURE__ */ new Set();
    const views = definition.views.map((view) => {
      if (typeof view.id !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(view.id) || ids.has(view.id) || typeof view.title !== "string" || !view.title.trim()) throw new ApplicationError("invalid-definition", "\u5E94\u7528\u89C6\u56FE\u5B9A\u4E49\u65E0\u6548\u3002");
      ids.add(view.id);
      return { id: view.id, title: view.title.trim() };
    });
    if (!ids.has("page")) throw new ApplicationError("invalid-definition", "\u6DF1\u5EA6\u5E94\u7528\u5FC5\u987B\u63D0\u4F9B\u5B8C\u6574\u9875\u9762\u3002");
    const clean = { id: definition.id, title: definition.title.trim(), version: definition.version, protocolVersion: 1, kind: "deep", views };
    await this.change((data) => {
      if (data.compositions?.some((row) => row.appId === clean.id) || data.applications.some((app) => app.id === clean.id) || this.contributions.has(clean.id)) throw new ApplicationError("application-conflict", "\u5E94\u7528\u6807\u8BC6\u5DF2\u6CE8\u518C\uFF0C\u8BF7\u4F7F\u7528\u4E0D\u540C\u6807\u8BC6\u3002", 409);
      data.deepApplicationIds ??= [];
      if (!data.deepApplicationIds.includes(clean.id)) data.deepApplicationIds.push(clean.id);
      return clean;
    }, () => this.contributions.set(clean.id, clean));
    return () => {
      if (this.contributions.get(clean.id) === clean) this.contributions.delete(clean.id);
    };
  }
  async register(definition) {
    if (definition?.protocolVersion !== 1) throw new ApplicationError("protocol-incompatible", "\u5E94\u7528\u534F\u8BAE\u7248\u672C\u4E0D\u517C\u5BB9\uFF0C\u5F53\u524D\u652F\u6301\u7248\u672C1\u3002");
    if (typeof definition.id !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(definition.id) || typeof definition.title !== "string" || !definition.title.trim() || typeof definition.version !== "string" || !definition.version.trim() || definition.kind !== "web") throw new ApplicationError("invalid-definition", "\u8BF7\u586B\u5199\u5E94\u7528\u6807\u8BC6\u3001\u540D\u79F0\u3001\u7248\u672C\u548C\u7F51\u9875\u5165\u53E3\u3002");
    let url;
    try {
      url = websiteEntry(definition.url, this.hostOrigin);
    } catch (error) {
      throw new ApplicationError("unsafe-entry", error.message);
    }
    const clean = { id: definition.id, title: definition.title.trim(), version: definition.version, protocolVersion: 1, kind: "web", url };
    return this.change((data) => {
      if (data.compositions?.some((row) => row.appId === clean.id) || data.deepApplicationIds?.includes(clean.id) || this.contributions.has(clean.id) || data.applications.some((a) => a.id === clean.id)) throw new ApplicationError("application-conflict", "\u5E94\u7528\u6807\u8BC6\u5DF2\u6CE8\u518C\uFF0C\u8BF7\u4F7F\u7528\u4E0D\u540C\u6807\u8BC6\u3002", 409);
      data.applications.push(clean);
      return clean;
    });
  }
  async catalog() {
    await this.pending;
    return structuredClone(this.available(await this.read()));
  }
  async unregister(appId) {
    return this.change((data) => {
      if (this.contributions.has(appId) || (data.compositions ?? []).some((row) => row.appId === appId)) throw new ApplicationError("contribution-owned", "\u8BF7\u7531\u8D21\u732E\u5E94\u7528\u7684\u63D2\u4EF6\u751F\u547D\u5468\u671F\u64A4\u9500\u5165\u53E3\u3002", 409);
      this.application(data, appId);
      data.applications = data.applications.filter((a) => a.id !== appId);
      return { id: appId, removed: true };
    });
  }
  available(data) {
    return [...data.applications.filter((a) => !this.contributions.has(a.id)), ...this.contributions.values(), ...(data.compositions ?? []).filter((row) => row.running).map(compositionDefinition)].map((app) => ({ ...app, ...this.lifecycle(data, app.id) }));
  }
  lifecycle(data, appId) {
    const row = data.lifecycle?.find((row2) => row2.appId === appId);
    return { enabled: row?.enabled ?? true, lifecycleRevision: row?.revision ?? 0 };
  }
  setEnabled(appId, enabled, revision2) {
    return this.change((data) => {
      if (typeof enabled !== "boolean" || !Number.isSafeInteger(revision2) || revision2 < 0) throw new ApplicationError("invalid-lifecycle", "\u505C\u7528\u64CD\u4F5C\u9700\u8981\u660E\u786E\u72B6\u6001\u4E0E\u7248\u672C\u3002");
      if (![...data.applications.map((a) => a.id), ...data.deepApplicationIds ?? [], ...(data.compositions ?? []).filter((row) => row.running).map((row) => row.appId), ...(data.lifecycle ?? []).map((row) => row.appId)].includes(appId)) throw new ApplicationError("application-missing", "\u5E94\u7528\u8EAB\u4EFD\u4E0D\u5B58\u5728\u3002", 404);
      const current2 = this.lifecycle(data, appId);
      if (current2.lifecycleRevision !== revision2) throw new ApplicationError("revision-conflict", "\u5E94\u7528\u72B6\u6001\u5DF2\u6539\u53D8\uFF0C\u8BF7\u5237\u65B0\u3002", 409);
      data.lifecycle ??= [];
      const next = { appId, enabled, revision: revision2 + 1 }, index = data.lifecycle.findIndex((row) => row.appId === appId);
      if (index < 0) data.lifecycle.push(next);
      else data.lifecycle[index] = next;
      data.schema = data.presentationStates?.length ? 4 : data.compositions?.length ? 3 : data.lifecycle.some((row) => !row.enabled) ? 2 : 1;
      return next;
    });
  }
  assertAvailable(data, appId) {
    const app = this.application(data, appId);
    if (!app.enabled) throw new ApplicationError("application-disabled", "\u5E94\u7528\u5DF2\u505C\u7528\uFF1B\u65B0\u5B9E\u4F8B\u548C\u65B0\u4EFB\u52A1\u5DF2\u963B\u6B62\uFF0C\u5386\u53F2\u539F\u751F\u4F1A\u8BDD\u4FDD\u7559\u3002", 409);
    return app;
  }
  async assertReadiness(appId) {
    await this.readinessGuard?.(appId);
  }
  async assertEnabled(appId) {
    await this.pending;
    await this.assertReadiness(appId);
    return structuredClone(this.assertAvailable(await this.read(), appId));
  }
  async resolveStoredView(id4) {
    await this.pending;
    const data = await this.read(), view = data.views.find((row) => row.id === id4);
    if (!view) throw new ApplicationError("view-missing", "\u6301\u4E45\u89C6\u56FE\u4E0D\u5B58\u5728\u3002", 404);
    return structuredClone({ view, instance: this.instance(data, view.instanceId) });
  }
  application(data, id4) {
    const found = this.available(data).find((a) => a.id === id4);
    if (!found) throw new ApplicationError("application-missing", "\u5E94\u7528\u672A\u6CE8\u518C\u6216\u5DF2\u79FB\u9664\uFF1B\u5B9E\u4F8B\u8BB0\u5F55\u4FDD\u7559\u3002", 404);
    return found;
  }
  instance(data, id4) {
    const found = data.instances.find((a) => a.id === id4);
    if (!found) throw new ApplicationError("instance-missing", "\u5B9E\u4F8B\u4E0D\u5B58\u5728\uFF1B\u8BF7\u68C0\u67E5\u5165\u53E3\u3002", 404);
    return found;
  }
  async latest(appId, projectId) {
    projectId = projectScope(projectId);
    await this.pending;
    const data = await this.read();
    this.application(data, appId);
    return structuredClone(data.instances.filter((i) => i.appId === appId && i.projectId === projectId).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0] ?? null);
  }
  async createInstance(appId, projectId) {
    projectId = projectScope(projectId);
    return this.gate.run(async () => {
      await this.readinessGuard?.(appId);
      return this.changeWithin((data) => {
        this.assertAvailable(data, appId);
        const record = { id: randomUUID2(), appId, projectId, revision: 1, createdAt: Date.now(), lastOpenedAt: nextUse(data) };
        data.instances.push(record);
        return record;
      });
    });
  }
  /** Trusted Host import intent only. Browser create never accepts caller-selected IDs. */
  ensureInstance({ id: id4, appId, projectId, operationId }) {
    this.provisionIdentity(id4, operationId);
    projectId = projectScope(projectId);
    return this.gate.run(async () => {
      await this.readinessGuard?.(appId);
      return this.changeWithin((data) => {
        this.assertAvailable(data, appId);
        const previous = data.instances.find((row) => row.id === id4), receipt = data.provisions?.find((row) => row.kind === "instance" && row.id === id4);
        if (previous) {
          if (!receipt || receipt.operationId !== operationId || previous.appId !== appId || previous.projectId !== projectId) throw new ApplicationError("provision-conflict", "\u76EE\u6807\u5B9E\u4F8B\u5DF2\u5B58\u5728\u4E14\u4E0D\u5C5E\u4E8E\u6B64\u63A5\u7BA1\u610F\u56FE\uFF0C\u672A\u8986\u76D6\u3002", 409);
          if (!data.provisions.some((row) => row.kind === "instance-admission" && row.id === id4)) data.provisions.push({ kind: "instance-admission", id: id4, operationId, state: "pending" });
          return previous;
        }
        if (receipt) throw new ApplicationError("provision-conflict", "\u63A5\u7BA1\u5B9E\u4F8B\u56DE\u6267\u4E0E\u76EE\u6807\u4E0D\u4E00\u81F4\uFF0C\u672A\u91CD\u5EFA\u3002", 409);
        const record = { id: id4, appId, projectId, revision: 1, createdAt: Date.now(), lastOpenedAt: nextUse(data) };
        data.instances.push(record);
        data.provisions ??= [];
        data.provisions.push({ kind: "instance", id: id4, operationId }, { kind: "instance-admission", id: id4, operationId, state: "pending" });
        return record;
      });
    });
  }
  provisionIdentity(id4, operationId) {
    const uuid = (value) => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
    if (!uuid(id4) || !uuid(operationId)) throw new ApplicationError("provision-invalid", "\u63A5\u7BA1\u9700\u8981\u56FA\u5B9A\u7684\u5B9E\u4F8B/\u89C6\u56FE\u4E0E\u64CD\u4F5C UUID\u3002", 400);
  }
  ensureView({ id: id4, instanceId, type = "page", operationId }) {
    this.provisionIdentity(id4, operationId);
    return this.change((data) => {
      const instance = this.instance(data, instanceId), app = this.application(data, instance.appId);
      if (typeof type !== "string" || (app.kind === "deep" ? !app.views.some((row) => row.id === type) : type !== "page")) throw new ApplicationError("view-unsupported", "\u5E94\u7528\u672A\u58F0\u660E\u6B64\u89C6\u56FE\u3002");
      const previous = data.views.find((row) => row.id === id4), receipt = data.provisions?.find((row) => row.kind === "view" && row.id === id4);
      if (previous) {
        if (!receipt || receipt.operationId !== operationId || previous.instanceId !== instanceId || previous.type !== type) throw new ApplicationError("provision-conflict", "\u76EE\u6807\u89C6\u56FE\u5DF2\u5B58\u5728\u4E14\u4E0D\u5C5E\u4E8E\u6B64\u63A5\u7BA1\u610F\u56FE\uFF0C\u672A\u8986\u76D6\u3002", 409);
        return previous;
      }
      if (receipt) throw new ApplicationError("provision-conflict", "\u63A5\u7BA1\u89C6\u56FE\u56DE\u6267\u4E0E\u76EE\u6807\u4E0D\u4E00\u81F4\uFF0C\u672A\u91CD\u5EFA\u3002", 409);
      const view = { id: id4, instanceId, type };
      data.views.push(view);
      data.provisions ??= [];
      data.provisions.push({ kind: "view", id: id4, operationId });
      instance.lastOpenedAt = nextUse(data);
      return view;
    });
  }
  async resume(id4) {
    await this.assertInstanceReady(id4);
    return this.change((data) => {
      const instance = this.instance(data, id4);
      this.application(data, instance.appId);
      instance.lastOpenedAt = nextUse(data);
      return instance;
    });
  }
  async attach(id4, projectId, revision2) {
    await this.assertInstanceReady(id4);
    projectId = projectScope(projectId, true);
    return this.change((data) => {
      const record = this.instance(data, id4);
      if (record.projectId !== null && record.projectId !== projectId) throw new ApplicationError("project-conflict", "\u8BE5\u5B9E\u4F8B\u5DF2\u5173\u8054\u5176\u4ED6\u9879\u76EE\uFF0C\u8BF7\u663E\u5F0F\u65B0\u5EFA\u5B9E\u4F8B\u3002", 409);
      if (record.projectId === projectId) return record;
      if (record.revision !== revision2) throw new ApplicationError("revision-conflict", "\u5B9E\u4F8B\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002", 409);
      record.projectId = projectId;
      record.revision++;
      return record;
    });
  }
  async createView(id4, type = "page") {
    await this.assertInstanceReady(id4);
    return this.change((data) => {
      const instance = this.instance(data, id4);
      const app = this.application(data, instance.appId);
      if (typeof type !== "string" || (app.kind === "deep" ? !app.views.some((v) => v.id === type) : type !== "page")) throw new ApplicationError("view-unsupported", "\u5E94\u7528\u672A\u58F0\u660E\u6B64\u89C6\u56FE\uFF0C\u8BF7\u9009\u62E9\u53EF\u7528\u6A21\u5757\u3002");
      const view = { id: randomUUID2(), instanceId: id4, type };
      data.views.push(view);
      instance.lastOpenedAt = nextUse(data);
      return view;
    });
  }
  async resolveView(id4) {
    await this.pending;
    const data = await this.read();
    const view = data.views.find((v) => v.id === id4);
    if (!view) throw new ApplicationError("view-missing", "\u89C6\u56FE\u4E0D\u5B58\u5728\uFF1B\u8BF7\u4ECE\u5E94\u7528\u5165\u53E3\u7EE7\u7EED\u3002", 404);
    const instance = this.instance(data, view.instanceId);
    await this.assertInstanceReady(instance.id, true);
    return structuredClone({ view, instance, application: this.application(data, instance.appId) });
  }
  async snapshot() {
    await this.pending;
    const data = await this.read();
    return structuredClone({ ...data, applications: this.available(data) });
  }
};

// src/framework/web-bridge.mjs
var reject = (code, message, status = 403) => {
  throw new ApplicationError(code, message, status);
};
var exact = (value, keys) => value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key2) => keys.includes(key2));
var WebBridgeDirectory = class {
  constructor({ applications, compositions, resources, roles, tasks, gate }) {
    Object.assign(this, { applications, compositions, resources, roles, tasks, gate });
    this.capabilities = /* @__PURE__ */ new Map();
    this.closed = false;
  }
  async target(viewId, moduleId, hostOrigin) {
    const context = await this.applications.resolveView(viewId);
    await this.applications.assertEnabled(context.instance.appId);
    if (context.application.kind !== "deep" || !context.application.composition) reject("bridge-target", "\u53EA\u6709\u5F53\u524D\u7EC4\u5408\u5E94\u7528\u7684\u7F51\u7AD9\u6A21\u5757\u652F\u6301\u6865\u63A5\u3002");
    const row = await this.compositions.get(context.instance.appId), recipe = row.running, page = context.view.type === "page" ? recipe.pages[0] : recipe.pages.find((page2) => "page." + page2.id === context.view.type), module = page?.modules.find((module2) => module2.id === moduleId);
    if (module?.type !== "website") reject("bridge-target", "\u7F51\u7AD9\u6A21\u5757\u5DF2\u66FF\u6362\u6216\u79FB\u9664\u3002");
    let url;
    try {
      url = controlledWebsiteEntry(module.config?.url, hostOrigin);
    } catch (error) {
      reject("bridge-origin", error.message);
    }
    const origin = new URL(url).origin, ref = recipe.connections.find((ref2) => ref2.id === module.connectionId);
    return { context, module, ref, url, origin, fingerprint: JSON.stringify([context.instance.id, context.instance.revision, context.application.lifecycleRevision, context.view.id, recipe.version, module, ref]) };
  }
  open(input) {
    return this.gate.run(async () => {
      if (this.closed) reject("bridge-closed", "\u6865\u63A5\u5DF2\u5173\u95ED\u3002");
      if (!exact(input, ["viewId", "moduleId", "hostOrigin", "allowRead", "allowPrepare"]) || typeof input.allowRead !== "boolean" || typeof input.allowPrepare !== "boolean" || !input.allowRead && !input.allowPrepare) reject("bridge-input", "\u8BF7\u660E\u786E\u9009\u62E9\u7F51\u7AD9\u53EF\u7528\u80FD\u529B\u3002");
      let host;
      try {
        host = new URL(input.hostOrigin);
        if (!["http:", "https:"].includes(host.protocol) || host.origin !== input.hostOrigin) throw Error();
      } catch {
        reject("bridge-input", "\u5BBF\u4E3B\u6765\u6E90\u65E0\u6548\u3002");
      }
      const target = await this.target(input.viewId, input.moduleId, input.hostOrigin);
      let resource = null, binding = null, contextRef = null;
      if (input.allowRead && !target.ref) reject("bridge-resource", "\u8BF7\u5148\u5728\u6A21\u5757\u5185\u9009\u62E9\u6570\u636E\u8FDE\u63A5\u3002");
      if (target.ref && (input.allowRead || input.allowPrepare)) {
        const current2 = await this.resources.resolve({ viewId: input.viewId, resourceId: target.ref.resourceId, action: "read" }), source = await this.applications.resolveView(target.ref.viewId);
        if (current2.ownerInstanceId !== source.instance.id) reject("bridge-resource", "\u8D44\u6599\u6388\u6743\u4E0E\u914D\u65B9\u6240\u9009\u6765\u6E90\u4E0D\u4E00\u81F4\u3002");
        resource = { id: target.ref.resourceId, ownerInstanceId: current2.ownerInstanceId, handler: current2.handler, connectionId: current2.connection?.id ?? null, revision: current2.connection?.revision ?? null };
        contextRef = { resourceId: target.ref.resourceId, ...target.module.config?.taskSelection !== void 0 ? { selection: structuredClone(target.module.config.taskSelection) } : {} };
      }
      if (input.allowPrepare) {
        if (!target.module.roleId || !this.roles || !this.tasks) reject("bridge-role", "\u8BF7\u5148\u5173\u8054\u5E76\u521B\u5EFA\u5F53\u524D\u6A21\u5757\u7684\u89D2\u8272\u3002");
        const role = await this.roles.read(target.context.instance.id, target.module.roleId);
        if (role.unavailable || role.binding?.phase !== "ready") reject("bridge-role", "\u6A21\u5757\u89D2\u8272\u4F1A\u8BDD\u5C1A\u672A\u5C31\u7EEA\u3002");
        binding = { roleId: target.module.roleId, revision: role.binding.revision, sessionId: role.binding.sessionId };
        if (contextRef) try {
          await this.resources.captureTaskContexts(input.viewId, [contextRef]);
        } catch {
          reject("bridge-context", "\u6240\u9009\u8D44\u6599\u5C1A\u65E0\u6709\u6548\u53D7\u63A7\u4EFB\u52A1\u4E0A\u4E0B\u6587\u3002\u8BF7\u5728\u6A21\u5757\u5B57\u6BB5\u914D\u7F6E\u4E2D\u6309\u8D44\u6599Owner\u534F\u8BAE\u8BBE\u7F6EtaskSelection\uFF0C\u6216\u79FB\u9664\u8D44\u6599\u8FDE\u63A5\u540E\u51C6\u5907\u7EAF\u6587\u672C\u4EFB\u52A1\u3002");
        }
      }
      const cap = { id: randomUUID3(), revision: 1, epoch: randomUUID3(), viewId: input.viewId, moduleId: input.moduleId, hostOrigin: input.hostOrigin, url: target.url, origin: target.origin, fingerprint: target.fingerprint, instanceId: target.context.instance.id, allowRead: input.allowRead, resource, contextRef, binding, active: true, expiresAt: Date.now() + 6e5, requests: /* @__PURE__ */ new Set() };
      this.capabilities.set(cap.id, cap);
      return this.present(cap);
    });
  }
  present(cap) {
    return { id: cap.id, revision: cap.revision, epoch: cap.epoch, viewId: cap.viewId, moduleId: cap.moduleId, hostOrigin: cap.hostOrigin, instanceId: cap.instanceId, url: cap.url, origin: cap.origin, expiresAt: cap.expiresAt, methods: [...cap.allowRead ? ["read-resource"] : [], ...cap.binding ? ["prepare-task"] : []] };
  }
  async current(id4, revision2, epoch) {
    const cap = this.capabilities.get(id4);
    if (this.closed || !cap?.active || cap.revision !== revision2 || epoch !== void 0 && cap.epoch !== epoch || Date.now() >= cap.expiresAt) reject("bridge-revoked", "\u7F51\u7AD9\u6865\u63A5\u5DF2\u64A4\u9500\u3001\u5173\u95ED\u6216\u8FC7\u671F\uFF0C\u8BF7\u663E\u5F0F\u91CD\u65B0\u542F\u7528\u3002");
    const target = await this.target(cap.viewId, cap.moduleId, cap.hostOrigin);
    if (target.fingerprint !== cap.fingerprint) reject("bridge-changed", "\u5E94\u7528\u3001\u5B9E\u4F8B\u6216\u6A21\u5757\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u542F\u7528\u6865\u63A5\u3002");
    if (cap.binding) {
      const role = await this.roles.read(cap.instanceId, cap.binding.roleId);
      if (role.unavailable || role.binding?.phase !== "ready" || role.binding.sessionId !== cap.binding.sessionId || role.binding.revision !== cap.binding.revision) reject("bridge-changed", "\u89D2\u8272\u5173\u8054\u5DF2\u6539\u53D8\u3002");
    }
    if (cap.resource) {
      const current2 = await this.resources.resolve({ viewId: cap.viewId, resourceId: cap.resource.id, action: "read" });
      if (current2.handler !== cap.resource.handler || current2.ownerInstanceId !== cap.resource.ownerInstanceId || (current2.connection?.id ?? null) !== cap.resource.connectionId || (current2.connection?.revision ?? null) !== cap.resource.revision) reject("bridge-changed", "\u8D44\u6599\u6388\u6743\u5DF2\u6539\u53D8\u3002");
    }
    return cap;
  }
  revoke(id4, revision2) {
    return this.gate.run(() => {
      const cap = this.capabilities.get(id4);
      if (cap && cap.revision === revision2) {
        cap.active = false;
        cap.revision++;
      }
      return { revoked: true };
    });
  }
  async request(input) {
    const cap = await this.gate.run(async () => {
      if (!exact(input, ["capabilityId", "revision", "epoch", "requestId", "method", "params"]) || typeof input.requestId !== "string" || !/^[-a-zA-Z0-9_.]{1,80}$/.test(input.requestId) || typeof input.epoch !== "string" || input.epoch.length !== 36 || !Number.isSafeInteger(input.revision) || !exact(input.params, input.method === "prepare-task" ? ["text"] : [])) reject("bridge-input", "\u7F51\u9875\u8BF7\u6C42\u683C\u5F0F\u65E0\u6548\u3002");
      const cap2 = await this.current(input.capabilityId, input.revision, input.epoch);
      if (!this.present(cap2).methods.includes(input.method)) reject("bridge-method", "\u7F51\u9875\u4EC5\u53EF\u8BFB\u53D6\u6240\u9009\u8D44\u6599\u6216\u51C6\u5907\u4EFB\u52A1\u3002");
      if (cap2.requests.has(input.requestId) || cap2.requests.size >= 64) reject("bridge-request", "\u8BF7\u6C42\u5DF2\u4F7F\u7528\u6216\u672C\u6B21\u6388\u6743\u8BF7\u6C42\u989D\u5EA6\u5DF2\u7528\u5B8C\u3002");
      cap2.requests.add(input.requestId);
      return cap2;
    });
    let value;
    if (input.method === "read-resource") value = (await this.resources.call({ viewId: cap.viewId, resourceId: cap.resource.id, action: "read" })).value;
    else value = await this.gate.run(async () => {
      await this.current(cap.id, input.revision, input.epoch);
      const text6 = input.params.text;
      if (typeof text6 !== "string" || !text6.trim() || text6.length > 4e3) reject("bridge-input", "\u7F51\u9875\u4EFB\u52A1\u8BF4\u660E\u9700\u4E3A1\u81F34000\u5B57\u3002");
      const row = await this.tasks.prepareFromWeb({ viewId: cap.viewId, roleId: cap.binding.roleId, text: "\u7F51\u9875\u8BF7\u6C42\uFF08\u4E0D\u53EF\u4FE1\u8F93\u5165\uFF0C\u9700\u5728\u539F\u751F\u4EFB\u52A1\u9762\u677F\u5BA1\u9605\uFF09\uFF1A" + cap.origin + "\n" + text6, contexts: cap.contextRef ? [structuredClone(cap.contextRef)] : [] }, { kind: "website-module", origin: cap.origin, moduleId: cap.moduleId, capabilityId: cap.id, revision: cap.revision });
      return { taskId: row.id, revision: row.revision, status: row.status, notice: "\u4EC5\u5DF2\u51C6\u5907\uFF0C\u8BF7\u5728\u5F53\u524D\u5E94\u7528AI\u4EFB\u52A1\u9762\u677F\u5BA1\u9605\u5E76\u663E\u5F0F\u53D1\u9001\u3002" };
    });
    return this.gate.run(async () => {
      await this.current(cap.id, input.revision, input.epoch);
      if (Buffer.byteLength(JSON.stringify(value), "utf8") > 65536) reject("bridge-result-size", "\u6240\u9009\u8D44\u6E90\u8FC7\u5927\uFF0C\u7F51\u9875\u672A\u6536\u5230\u8D44\u6599\u3002", 413);
      return structuredClone(value);
    });
  }
  frame(id4) {
    return this.gate.run(async () => {
      const cap = this.capabilities.get(id4);
      if (!cap) reject("bridge-revoked", "\u6865\u63A5\u4E0D\u5B58\u5728\u3002");
      await this.current(id4, cap.revision, cap.epoch);
      return this.present(cap);
    });
  }
  close() {
    this.closed = true;
    for (const cap of this.capabilities.values()) cap.active = false;
    this.capabilities.clear();
    return Promise.resolve();
  }
};

// src/framework/web-bridge-frame.mjs
import { randomBytes } from "node:crypto";

// src/framework/web-bridge-protocol.mjs
function bridgeEnvelope(event, source, origin, cap, type = "worktable:request") {
  const value = event.data;
  const params = value?.params;
  if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).some((key2) => value.method !== "prepare-task" || key2 !== "text") || value.method === "prepare-task" && (typeof params.text !== "string" || !params.text.trim() || params.text.length > 4e3)) return false;
  return event.source === source && event.origin === origin && value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).every((key2) => ["type", "protocol", "capabilityId", "revision", "epoch", "viewId", "moduleId", "instanceId", "requestId", "method", "params"].includes(key2)) && value.type === type && value.protocol === 1 && value.capabilityId === cap.id && value.revision === cap.revision && value.epoch === cap.epoch && value.viewId === cap.viewId && value.moduleId === cap.moduleId && value.instanceId === cap.instanceId && typeof value.requestId === "string" && /^[-a-zA-Z0-9_.]{1,80}$/.test(value.requestId) && cap.methods.includes(value.method) && value.params && typeof value.params === "object" && !Array.isArray(value.params);
}

// src/framework/web-bridge-frame.mjs
function renderBridgeFrame(cap, hostOrigin) {
  const host = new URL(hostOrigin), url = new URL(controlledWebsiteEntry(cap.url, hostOrigin)), origin = new URL(cap.origin);
  if (!["http:", "https:"].includes(url.protocol) || url.origin !== origin.origin || origin.origin === host.origin || origin.hostname === host.hostname && (!origin.port || !host.port || origin.port === host.port)) throw Error("\u6865\u63A5\u7F51\u7AD9\u5FC5\u987B\u662F\u72EC\u7ACB\u6765\u6E90\uFF1B\u540C\u5BBF\u4E3B\u7684\u9ED8\u8BA4\u7AEF\u53E3\u6216\u540C\u7AEF\u53E3\u6765\u6E90\u4E0D\u53EF\u7528\u3002");
  const childPolicy = `default-src 'none'; script-src ${origin.origin} 'unsafe-inline'; style-src ${origin.origin} 'unsafe-inline'; img-src ${origin.origin} data:; connect-src ${origin.origin}; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
  const nonce = randomBytes(24).toString("base64"), data = JSON.stringify({ ...cap, hostOrigin }).replaceAll("<", "\\u003c").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
  const script = `const cap=${data};const valid=${bridgeEnvelope.toString()};const child=document.querySelector('iframe');if(!('csp' in child)){child.remove();parent.postMessage({type:'worktable:unsupported',capabilityId:cap.id,revision:cap.revision,epoch:cap.epoch},cap.hostOrigin);throw Error('CSP Embedded Enforcement required')}let loaded=false,active=true;const send=value=>parent.postMessage(value,cap.hostOrigin);child.addEventListener('load',()=>{if(!active)return;if(loaded){active=false;child.remove();send({type:'worktable:navigated',capabilityId:cap.id,revision:cap.revision,epoch:cap.epoch});return}loaded=true;child.contentWindow.postMessage({type:'worktable:init',protocol:1,capabilityId:cap.id,revision:cap.revision,epoch:cap.epoch,viewId:cap.viewId,instanceId:cap.instanceId,moduleId:cap.moduleId,methods:cap.methods},cap.origin)});window.addEventListener('message',event=>{if(!active||!loaded)return;if(event.source===child.contentWindow&&event.origin===cap.origin&&event.data?.type==='worktable:ready'&&event.data.capabilityId===cap.id&&event.data.revision===cap.revision&&event.data.epoch===cap.epoch){send({...event.data,type:'worktable:ready'});return}if(valid(event,child.contentWindow,cap.origin,cap)){send({...event.data,type:'worktable:relay'});return}const value=event.data;if(event.source===parent&&event.origin===cap.hostOrigin&&value?.type==='worktable:response'&&value.capabilityId===cap.id&&value.revision===cap.revision&&value.epoch===cap.epoch)child.contentWindow.postMessage(value,cap.origin)});child.src=cap.url;`;
  const csp = `default-src 'none'; script-src 'nonce-${nonce}'; frame-src ${origin.origin}; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; object-src 'none'`;
  return { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": csp, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" }, body: `<!doctype html><html><head><meta charset="utf-8"><title>\u5DE5\u4F5C\u53F0\u53D7\u63A7\u7F51\u9875\u6865\u63A5</title></head><body><iframe title="\u5DF2\u663E\u5F0F\u6388\u6743\u7684\u7F51\u7AD9" sandbox="allow-scripts allow-same-origin" csp="${childPolicy}" referrerpolicy="no-referrer" width="100%" height="280"></iframe><script nonce="${nonce}">${script}</script></body></html>` };
}
function renderCspProbe(hostOrigin) {
  const nonce = randomBytes(24).toString("base64");
  return { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "allow-csp-from": hostOrigin, "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'self'`, "x-content-type-options": "nosniff" }, body: `<!doctype html><body data-worktable-csp-probe="blocked"><script nonce="${nonce}">document.body.dataset.worktableCspProbe='executed'</script>` };
}

// src/framework/request-lifetime.mjs
var RequestLifetime = class {
  constructor() {
    this.requests = /* @__PURE__ */ new Set();
    this.controller = new AbortController();
    this.retiring = false;
    this.closePromise = null;
  }
  check() {
    if (this.retiring) throw new PersistenceError("generation-changed", "\u8BF7\u6C42\u6240\u5C5E\u670D\u52A1\u5DF2\u5173\u95ED\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002");
  }
  run(operation) {
    const task = Promise.resolve().then(() => {
      this.check();
      return operation();
    });
    this.requests.add(task);
    void task.finally(() => this.requests.delete(task)).catch(() => {
    });
    return task;
  }
  close(dispose) {
    if (!this.closePromise) {
      this.retiring = true;
      this.controller.abort();
      this.closePromise = (async () => {
        await Promise.allSettled([...this.requests]);
        await dispose();
      })();
    }
    return this.closePromise;
  }
};

// src/framework/request-body.mjs
async function readRequestText(request, limit, tooLarge, retiring) {
  const timeout = AbortSignal.timeout(15e3), signal = retiring ? AbortSignal.any([timeout, retiring]) : timeout;
  const aborted = () => {
    const error = new Error(retiring?.aborted ? "\u8BF7\u6C42\u6240\u5C5E\u670D\u52A1\u5DF2\u5173\u95ED\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002" : "\u8BF7\u6C42\u6B63\u6587\u8BFB\u53D6\u8D85\u65F6\uFF0C\u8BF7\u91CD\u8BD5\u3002");
    error.code = retiring?.aborted ? "generation-changed" : "request-timeout";
    error.status = retiring?.aborted ? 503 : 408;
    return error;
  };
  const chunks = [];
  let bytes = 0, rejectAbort;
  const interrupted = new Promise((_, reject3) => rejectAbort = reject3);
  const stop = () => {
    rejectAbort(aborted());
    request.destroy?.();
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (signal.aborted) throw aborted();
    const iterator = request[Symbol.asyncIterator]();
    while (true) {
      const next = await Promise.race([iterator.next(), interrupted]);
      if (next.done) break;
      const buffer = Buffer.from(next.value);
      bytes += buffer.length;
      if (bytes > limit) throw tooLarge();
      chunks.push(buffer);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

// src/framework/web-bridge-host.mjs
function mountWebBridge(ctx2) {
  let runtime = null;
  ctx2.inject(["worktableApplications", "worktableCompositions", "worktableResources", "worktableRoles", "worktableTasks", "worktableAdmission", "connection", "connection.authentication"], (child) => {
    const service = new WebBridgeDirectory({ applications: child.worktableApplications, compositions: child.worktableCompositions, resources: child.worktableResources, roles: child.worktableRoles, tasks: child.worktableTasks, gate: child.worktableAdmission }), owned = { service, connection: child.connection, lifetime: new RequestLifetime() };
    runtime = owned;
    child.provide("worktableWebBridge", service);
    child.effect(() => async () => {
      if (runtime === owned) runtime = null;
      await service.close();
      await owned.lifetime.close(async () => {
      });
    }, "worktable opt-in web bridge owner");
  });
  for (const mode of ["api", "frame", "probe"]) ctx2.effect(() => ctx2.webServer.register({ kind: "exact", path: mode === "api" ? "/api/worktable/bridge" : "/api/worktable/bridge/" + mode, handler: async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    }, owned = runtime;
    try {
      if (!owned) return send(503, { code: "bridge-unavailable", error: "\u7F51\u9875\u6865\u63A5\u670D\u52A1\u6682\u4E0D\u53EF\u7528\u3002" });
      const admission = owned.connection.admit(req);
      if ("rejection" in admission) return send(admission.rejection, { code: "unauthorized", error: "\u8BF7\u767B\u5F55\u5F53\u524DDSH\u3002" });
      await owned.lifetime.run(async () => {
        const origin = new URL((req.socket?.encrypted ? "https:" : "http:") + "//" + req.headers.host).origin;
        if (mode === "probe") {
          if (req.method !== "GET") return send(405, { error: "GET required" });
          const document2 = renderCspProbe(origin);
          res.writeHead(200, document2.headers);
          return res.end(document2.body);
        }
        if (mode === "frame") {
          if (req.method !== "GET") return send(405, { error: "GET required" });
          const cap = await owned.service.frame(new URL(req.url, origin).searchParams.get("id"));
          if (cap.hostOrigin !== void 0 && cap.hostOrigin !== origin) throw new ApplicationError("bridge-origin", "\u5BBF\u4E3B\u6765\u6E90\u5DF2\u6539\u53D8\u3002", 403);
          const document2 = renderBridgeFrame(cap, origin);
          res.writeHead(200, document2.headers);
          return res.end(document2.body);
        }
        if (req.method !== "POST") return send(405, { error: "POST required" });
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, { error: "JSON required" });
        const text6 = await readRequestText(req, 16384, () => new ApplicationError("request-too-large", "\u7F51\u9875\u6865\u63A5\u8BF7\u6C42\u8FC7\u5927\u3002", 413), owned.lifetime.controller.signal);
        let body;
        try {
          body = JSON.parse(text6);
        } catch {
          throw new ApplicationError("invalid-request", "JSON\u65E0\u6548\u3002");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApplicationError("invalid-request", "\u8BF7\u6C42\u683C\u5F0F\u65E0\u6548\u3002");
        owned.lifetime.check();
        let result;
        switch (body.action) {
          case "open": {
            if (Object.keys(body).some((key2) => !["action", "viewId", "moduleId", "allowRead", "allowPrepare"].includes(key2))) throw new ApplicationError("bridge-input", "\u8BF7\u52FF\u5728\u7F51\u9875\u80FD\u529B\u4E2D\u6307\u5B9A\u5176\u4ED6\u6765\u6E90\u6216\u76EE\u6807\u3002", 400);
            const { action, ...input } = body;
            result = await owned.service.open({ ...input, hostOrigin: origin });
            break;
          }
          case "revoke": {
            if (Object.keys(body).some((key2) => !["action", "id", "revision"].includes(key2))) throw new ApplicationError("bridge-input", "\u64A4\u9500\u8BF7\u6C42\u65E0\u6548\u3002");
            result = await owned.service.revoke(body.id, body.revision);
            break;
          }
          case "request": {
            const { action, ...input } = body;
            result = await owned.service.request(input);
            break;
          }
          default:
            throw new ApplicationError("bridge-input", "\u6B64\u5165\u53E3\u4E0D\u652F\u6301\u53D1\u9001\u3001\u6A21\u578B\u6216\u4EFB\u610F\u5DE5\u5177\u3002", 403);
        }
        send(200, result);
      });
    } catch (error) {
      send(error.status ?? 500, { code: error.code ?? "bridge-failed", error: error.status ? error.message : "\u7F51\u9875\u6865\u63A5\u5931\u8D25\uFF0C\u672A\u81EA\u52A8\u91CD\u8BD5\u3002" });
    }
  } }), "worktable authenticated limited website bridge");
}

// src/framework/migrations.mjs
import { randomUUID as randomUUID4 } from "node:crypto";
var MigrationError = class extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
};
var fail3 = (code, message, status) => {
  throw new MigrationError(code, message, status);
};
var text3 = (value, max = 200) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
var id3 = (value) => text3(value, 80) && /^[a-z][a-z0-9.-]*$/.test(value);
function state(data) {
  if (data?.schema !== 1 || !Array.isArray(data.baselines) || !Array.isArray(data.plans)) throw Error("Invalid migration state");
  const seen = /* @__PURE__ */ new Set();
  for (const row of data.baselines) {
    if (!id3(row.appId) || !text3(row.instanceId) || !text3(row.applicationVersion, 80) || !text3(row.dataVersion, 80) || !text3(row.dataRevision) || !Number.isSafeInteger(row.revision) || row.revision < 1 || seen.has(row.instanceId)) throw Error("Invalid baseline");
    seen.add(row.instanceId);
  }
  const plans = /* @__PURE__ */ new Set();
  for (const row of data.plans) {
    if (!text3(row.id) || plans.has(row.id) || !text3(row.viewId) || !text3(row.ownerKey) || !data.baselines.some((base) => base.instanceId === row.instanceId && base.appId === row.appId) || !["prepared", "executing", "applied", "failed", "recovering", "recovered", "discarded"].includes(row.status) || !Number.isSafeInteger(row.revision) || row.revision < 1 || ![row.fromApplicationVersion, row.toApplicationVersion, row.fromDataVersion, row.toDataVersion].every((value) => text3(value, 80)) || !text3(row.dataRevision) || !text3(row.impact, 4e3) || !text3(row.recovery, 4e3) || typeof row.irreversible !== "boolean") throw Error("Invalid migration plan");
    plans.add(row.id);
  }
}
var MigrationDirectory = class {
  constructor(file, applications, { gate = new AdmissionGate() } = {}) {
    this.applications = applications;
    this.gate = gate;
    this.store = new ProfileFileStore(file, () => ({ schema: 1, baselines: [], plans: [] }), state);
    this.owners = /* @__PURE__ */ new Map();
    this.pending = Promise.resolve();
    this.closed = false;
  }
  contribute(appId, owner) {
    if (!id3(appId) || this.owners.has(appId) || typeof owner?.inspect !== "function" || typeof owner?.plan !== "function" || typeof owner?.execute !== "function" || !Array.isArray(owner.applicationVersions) || !owner.applicationVersions.length || owner.applicationVersions.some((value) => !text3(value, 80))) fail3("invalid-migration-owner", "\u8FC1\u79FB\u6240\u5C5E\u5E94\u7528\u9700\u8981\u53EA\u8BFB\u68C0\u67E5\u3001\u8BA1\u5212\u548C\u6267\u884C\u63A5\u53E3\u3002");
    const entry = { owner: { applicationVersions: [...owner.applicationVersions], inspect: owner.inspect.bind(owner), plan: owner.plan.bind(owner), execute: owner.execute.bind(owner), ...typeof owner.recover === "function" ? { recover: owner.recover.bind(owner) } : {} }, key: randomUUID4() };
    this.owners.set(appId, entry);
    return () => {
      if (this.owners.get(appId) === entry) this.owners.delete(appId);
    };
  }
  serial(operation) {
    if (this.closed) return Promise.reject(new MigrationError("unavailable", "\u8FC1\u79FB\u670D\u52A1\u5DF2\u5173\u95ED\u3002", 503));
    const result = this.gate.run(operation);
    this.pending = result.catch(() => {
    });
    return result;
  }
  async context(viewId) {
    const context = await this.applications.resolveView(viewId);
    if (context.application.kind !== "deep" || context.application.protocolVersion !== 1) fail3("migration-context-required", "\u8BF7\u4ECE\u5DF2\u767B\u8BB0\u7684\u6DF1\u5EA6\u5E94\u7528\u89C6\u56FE\u6838\u5BF9\u5347\u7EA7\u3002", 403);
    return context;
  }
  async inspection(entry, instanceId) {
    const value = await entry.owner.inspect(instanceId);
    if (!text3(value?.dataVersion, 80) || !text3(value?.revision)) fail3("owner-inspection-invalid", "\u6240\u5C5E\u5E94\u7528\u65E0\u6CD5\u8BC1\u660E\u5F53\u524D\u8D44\u6599\u7248\u672C\uFF0C\u5347\u7EA7\u5DF2\u963B\u6B62\u3002");
    return { dataVersion: value.dataVersion, revision: value.revision };
  }
  ensureOwner(appId, entry, applicationVersion) {
    if (!entry || this.owners.get(appId) !== entry) fail3("owner-unavailable", "\u6240\u5C5E\u5E94\u7528\u8FC1\u79FB\u6240\u6709\u8005\u5DF2\u66F4\u6362\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\uFF1B\u539F\u8D44\u6599\u4FDD\u7559\u3002");
    if (!entry.owner.applicationVersions.includes(applicationVersion)) fail3("definition-incompatible", "\u6240\u5C5E\u5E94\u7528\u672A\u58F0\u660E\u652F\u6301\u5F53\u524D\u5B9A\u4E49\u7248\u672C\uFF0C\u5347\u7EA7\u5DF2\u963B\u6B62\u3002");
  }
  async get(viewId) {
    const context = await this.context(viewId), data = await this.store.read(), baseline = data.baselines.find((row) => row.instanceId === context.instance.id), entry = this.owners.get(context.instance.appId);
    let inspection = null, inspectionError = null;
    if (entry) try {
      inspection = await this.inspection(entry, context.instance.id);
    } catch (error) {
      inspectionError = String(error.message ?? error).slice(0, 2e3);
    }
    const plans = data.plans.filter((row) => row.instanceId === context.instance.id), pending = plans.find((row) => ["executing", "failed", "recovering"].includes(row.status));
    const status = !baseline ? "legacy-unverified" : pending ? pending.status === "failed" ? "recovery-required" : "unknown" : !entry ? "owner-unavailable" : !entry.owner.applicationVersions.includes(context.application.version) ? "definition-incompatible" : !inspection ? "inspection-unavailable" : baseline.applicationVersion !== context.application.version || baseline.dataVersion !== inspection.dataVersion ? "migration-required" : "ready";
    return { appId: context.instance.appId, instanceId: context.instance.id, viewId, applicationVersion: context.application.version, managed: !!baseline, status, baseline: baseline ?? null, inspection, inspectionError, ownerAvailable: !!entry, recoveryAvailable: typeof entry?.owner.recover === "function", plans: plans.map((row) => ({ ...row, status: ["executing", "recovering"].includes(row.status) ? "unknown" : row.status })) };
  }
  adopt(input) {
    return this.serial(async () => {
      if (input.confirmed !== true) fail3("confirmation-required", "\u8BF7\u660E\u786E\u786E\u8BA4\u5F53\u524D\u58F0\u660E\u57FA\u7EBF\uFF1B\u8FD9\u4E0D\u4F1A\u8FC1\u79FB\u4E1A\u52A1\u8D44\u6599\u3002");
      const context = await this.context(input.viewId), entry = this.owners.get(context.instance.appId);
      if (!entry) fail3("owner-unavailable", "\u6240\u5C5E\u5E94\u7528\u672A\u63A5\u5165\u8FC1\u79FB\u68C0\u67E5\uFF1B\u65E7\u5E94\u7528\u4E0D\u5BA3\u79F0\u5347\u7EA7\u53D7\u4FDD\u62A4\u3002");
      this.ensureOwner(context.instance.appId, entry, context.application.version);
      const inspection = await this.inspection(entry, context.instance.id);
      this.ensureOwner(context.instance.appId, entry, context.application.version);
      if (input.applicationVersion !== context.application.version || input.dataVersion !== inspection.dataVersion || input.dataRevision !== inspection.revision) fail3("inspection-changed", "\u5E94\u7528\u6216\u8D44\u6599\u7248\u672C\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u518D\u786E\u8BA4\u3002");
      const data = await this.store.read();
      if (data.baselines.some((row) => row.instanceId === context.instance.id)) fail3("already-managed", "\u5DF2\u6709\u53D7\u7BA1\u57FA\u7EBF\uFF0C\u4E0D\u5141\u8BB8\u91CD\u65B0\u786E\u8BA4\u7ED5\u8FC7\u8FC1\u79FB\u3002");
      const baseline = { appId: context.instance.appId, instanceId: context.instance.id, applicationVersion: context.application.version, dataVersion: inspection.dataVersion, dataRevision: inspection.revision, revision: 1 };
      data.baselines.push(baseline);
      await this.store.write(data);
      return structuredClone(baseline);
    });
  }
  prepare(input) {
    return this.serial(async () => {
      const context = await this.context(input.viewId), data = await this.store.read(), baseline = data.baselines.find((row) => row.instanceId === context.instance.id), entry = this.owners.get(context.instance.appId);
      if (!baseline) fail3("baseline-required", "\u8BF7\u5148\u7531\u6240\u5C5E\u5E94\u7528\u53EA\u8BFB\u6838\u5BF9\u5E76\u660E\u786E\u786E\u8BA4\u5F53\u524D\u57FA\u7EBF\u3002");
      this.ensureOwner(context.instance.appId, entry, context.application.version);
      if (data.plans.some((row) => row.instanceId === context.instance.id && !["applied", "recovered", "discarded"].includes(row.status))) fail3("migration-pending", "\u5DF2\u6709\u672A\u5904\u7406\u8BA1\u5212\uFF1B\u8BF7\u5148\u653E\u5F03\u51C6\u5907\u5185\u5BB9\u6216\u5904\u7406\u6062\u590D\u3002");
      const inspection = await this.inspection(entry, context.instance.id);
      if (inspection.dataVersion !== baseline.dataVersion) fail3("data-version-unknown", "\u5F53\u524D\u4E1A\u52A1\u7248\u672C\u4E0D\u7B26\uFF0C\u4E0D\u80FD\u4ECE\u672A\u77E5\u72B6\u6001\u7EE7\u7EED\u8FC1\u79FB\u3002");
      const frozen = { appId: context.instance.appId, instanceId: context.instance.id, fromApplicationVersion: baseline.applicationVersion, toApplicationVersion: context.application.version, fromDataVersion: inspection.dataVersion, dataRevision: inspection.revision };
      const proposed = await entry.owner.plan(structuredClone(frozen));
      this.ensureOwner(context.instance.appId, entry, context.application.version);
      if (!proposed || Object.entries(frozen).some(([key2, value]) => proposed[key2] !== value) || !text3(proposed.toDataVersion, 80) || !text3(proposed.impact, 4e3) || !text3(proposed.recovery, 4e3) || typeof proposed.irreversible !== "boolean") fail3("migration-plan-invalid", "\u6240\u5C5E\u5E94\u7528\u8BA1\u5212\u7F3A\u5C11\u56FA\u5B9A\u7248\u672C\u3001\u5F71\u54CD\u6216\u6062\u590D\u8BF4\u660E\u3002");
      const plan = { ...frozen, id: randomUUID4(), viewId: input.viewId, ownerKey: entry.key, baselineRevision: baseline.revision, toDataVersion: proposed.toDataVersion, impact: proposed.impact, irreversible: proposed.irreversible, recovery: proposed.recovery, status: "prepared", revision: 1 };
      data.plans.push(plan);
      await this.store.write(data);
      return structuredClone(plan);
    });
  }
  async checkedPlan(data, input) {
    const plan = data.plans.find((row) => row.id === input.id);
    if (!plan || plan.revision !== input.revision) fail3("plan-changed", "\u8BA1\u5212\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
    return plan;
  }
  discard(input) {
    return this.serial(async () => {
      const data = await this.store.read(), plan = await this.checkedPlan(data, input);
      if (plan.status !== "prepared") fail3("migration-pending", "\u6267\u884C\u540E\u7684\u8BA1\u5212\u53EA\u80FD\u901A\u8FC7\u6062\u590D\u5165\u53E3\u5904\u7406\u3002");
      plan.status = "discarded";
      plan.revision++;
      await this.store.write(data);
      return structuredClone(plan);
    });
  }
  confirm(input) {
    return this.serial(async () => {
      if (input.confirmed !== true) fail3("confirmation-required", "\u8BF7\u660E\u786E\u786E\u8BA4\u8BA1\u5212\u540E\u518D\u6267\u884C\u3002");
      const data = await this.store.read(), plan = await this.checkedPlan(data, input);
      if (plan.status !== "prepared") fail3("migration-pending", "\u6B64\u8BA1\u5212\u5DF2\u6267\u884C\u6216\u7ED3\u679C\u672A\u77E5\uFF0C\u4E0D\u4F1A\u91CD\u653E\u3002");
      if (plan.irreversible && input.irreversibleConfirmed !== true) fail3("irreversible-confirmation-required", "\u6B64\u8BA1\u5212\u5305\u542B\u4E0D\u53EF\u9006\u5F71\u54CD\uFF0C\u8BF7\u5355\u72EC\u786E\u8BA4\uFF1B\u5E73\u53F0\u4E0D\u627F\u8BFA\u81EA\u52A8\u56DE\u6EDA\u3002");
      const context = await this.context(plan.viewId), entry = this.owners.get(plan.appId), baseline = data.baselines.find((row) => row.instanceId === plan.instanceId);
      this.ensureOwner(plan.appId, entry, context.application.version);
      if (entry.key !== plan.ownerKey || context.instance.id !== plan.instanceId || context.application.version !== plan.toApplicationVersion || baseline.revision !== plan.baselineRevision) fail3("plan-changed", "\u6765\u6E90\u3001\u5B9A\u4E49\u6216\u6240\u5C5E\u5E94\u7528\u5DF2\u53D8\u5316\uFF0C\u8BF7\u653E\u5F03\u65E7\u8BA1\u5212\u540E\u91CD\u65B0\u51C6\u5907\u3002");
      const before = await this.inspection(entry, plan.instanceId);
      this.ensureOwner(plan.appId, entry, context.application.version);
      if (before.dataVersion !== plan.fromDataVersion || before.revision !== plan.dataRevision) fail3("inspection-changed", "\u4E1A\u52A1\u8D44\u6599\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u653E\u5F03\u65E7\u8BA1\u5212\u540E\u91CD\u65B0\u51C6\u5907\u3002");
      plan.status = "executing";
      plan.revision++;
      await this.store.write(data);
      try {
        await entry.owner.execute(structuredClone(plan));
        this.ensureOwner(plan.appId, entry, context.application.version);
        const after = await this.inspection(entry, plan.instanceId);
        this.ensureOwner(plan.appId, entry, context.application.version);
        if (after.dataVersion !== plan.toDataVersion) fail3("migration-result-unverified", "\u6240\u5C5E\u5E94\u7528\u672A\u8BC1\u660E\u76EE\u6807\u4E1A\u52A1\u7248\u672C\uFF0C\u5FC5\u987B\u5148\u6062\u590D\u3002");
        Object.assign(baseline, { applicationVersion: plan.toApplicationVersion, dataVersion: after.dataVersion, dataRevision: after.revision, revision: baseline.revision + 1 });
        plan.status = "applied";
        plan.result = after;
        plan.revision++;
        await this.store.write(data);
        return structuredClone(plan);
      } catch (error) {
        plan.status = "failed";
        plan.notice = String(error.message ?? error).slice(0, 2e3);
        plan.revision++;
        try {
          await this.store.write(data);
        } catch {
        }
        throw new MigrationError("migration-recovery-required", "\u6267\u884C\u5931\u8D25\u6216\u7ED3\u679C\u672A\u786E\u8BA4\uFF1B\u65B0\u51C6\u5165\u5DF2\u963B\u6B62\uFF0C\u8BF7\u4F7F\u7528\u6240\u5C5E\u5E94\u7528\u6062\u590D\u5165\u53E3\u3002");
      }
    });
  }
  recover(input) {
    return this.serial(async () => {
      if (input.confirmed !== true) fail3("confirmation-required", "\u8BF7\u660E\u786E\u786E\u8BA4\u6240\u5C5E\u5E94\u7528\u7684\u6062\u590D\u64CD\u4F5C\u3002");
      const data = await this.store.read(), plan = await this.checkedPlan(data, input);
      if (!["failed", "executing", "recovering"].includes(plan.status)) fail3("recovery-not-required", "\u6B64\u8BA1\u5212\u6CA1\u6709\u5F85\u5904\u7406\u7684\u5931\u8D25\u6216\u672A\u77E5\u7ED3\u679C\u3002");
      if (plan.irreversible && input.irreversibleConfirmed !== true) fail3("irreversible-confirmation-required", "\u8BF7\u5355\u72EC\u786E\u8BA4\u4E0D\u53EF\u9006\u5F71\u54CD\uFF1B\u6062\u590D\u4E0D\u7B49\u4E8E\u81EA\u52A8\u56DE\u6EDA\u3002");
      const entry = this.owners.get(plan.appId);
      if (!entry || typeof entry.owner.recover !== "function") fail3("recovery-unavailable", "\u6240\u5C5E\u5E94\u7528\u672A\u63D0\u4F9B\u53EF\u9A8C\u8BC1\u7684\u6062\u590D\u5165\u53E3\uFF1B\u539F\u8BB0\u5F55\u548C\u963B\u65AD\u72B6\u6001\u4FDD\u7559\u3002");
      const stored = await this.applications.resolveStoredView(plan.viewId);
      if (stored.instance.id !== plan.instanceId || stored.instance.appId !== plan.appId) fail3("source-changed", "\u539F\u5B9E\u4F8B\u5DF2\u53D8\u5316\uFF0C\u62D2\u7EDD\u6062\u590D\u3002");
      const before = await this.inspection(entry, plan.instanceId);
      if (before.revision !== input.dataRevision) fail3("inspection-changed", "\u6062\u590D\u524D\u8D44\u6599\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
      if (this.owners.get(plan.appId) !== entry) fail3("owner-unavailable", "\u6062\u590D\u6240\u5C5E\u5E94\u7528\u5DF2\u6362\u4EE3\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
      plan.status = "recovering";
      plan.revision++;
      await this.store.write(data);
      try {
        const result = await entry.owner.recover({ ...structuredClone(plan), recoveryDataRevision: before.revision });
        if (this.owners.get(plan.appId) !== entry) fail3("owner-unavailable", "\u6062\u590D\u671F\u95F4\u6240\u5C5E\u5E94\u7528\u5DF2\u66F4\u6362\u3002");
        const after = await this.inspection(entry, plan.instanceId), old = result?.applicationVersion === plan.fromApplicationVersion && after.dataVersion === plan.fromDataVersion, next = result?.applicationVersion === plan.toApplicationVersion && after.dataVersion === plan.toDataVersion;
        if (this.owners.get(plan.appId) !== entry) fail3("owner-unavailable", "\u6062\u590D\u68C0\u67E5\u671F\u95F4\u6240\u5C5E\u5E94\u7528\u5DF2\u66F4\u6362\u3002");
        if (!old && !next) fail3("recovery-unverified", "\u6240\u5C5E\u5E94\u7528\u672A\u8BC1\u660E\u539F\u7248\u672C\u6216\u76EE\u6807\u7248\u672C\u7684\u6062\u590D\u7ED3\u679C\u3002");
        const baseline = data.baselines.find((row) => row.instanceId === plan.instanceId);
        Object.assign(baseline, { applicationVersion: result.applicationVersion, dataVersion: after.dataVersion, dataRevision: after.revision, revision: baseline.revision + 1 });
        plan.status = "recovered";
        plan.result = { ...after, applicationVersion: result.applicationVersion };
        plan.revision++;
        await this.store.write(data);
        return structuredClone(plan);
      } catch (error) {
        plan.status = "failed";
        plan.notice = String(error.message ?? error).slice(0, 2e3);
        plan.revision++;
        try {
          await this.store.write(data);
        } catch {
        }
        throw new MigrationError("migration-recovery-required", "\u6062\u590D\u7ED3\u679C\u672A\u786E\u8BA4\uFF1B\u539F\u8BB0\u5F55\u4FDD\u7559\uFF0C\u65B0\u51C6\u5165\u7EE7\u7EED\u963B\u6B62\u3002");
      }
    });
  }
  async assertReady(appId) {
    const data = await this.store.read(), baselines = data.baselines.filter((row) => row.appId === appId);
    if (!baselines.length) return;
    if (data.plans.some((row) => row.appId === appId && ["executing", "failed", "recovering"].includes(row.status))) fail3("migration-recovery-required", "\u53D7\u7BA1\u8FC1\u79FB\u6267\u884C\u4E2D\u3001\u5931\u8D25\u6216\u7ED3\u679C\u672A\u77E5\uFF1B\u65B0\u51C6\u5165\u5DF2\u963B\u6B62\uFF0C\u539F\u751F\u5386\u53F2\u53EF\u67E5\u770B\u4E0EStop\u3002");
    const entry = this.owners.get(appId);
    if (!entry) fail3("owner-unavailable", "\u53D7\u7BA1\u5E94\u7528\u7684\u8D44\u6599\u6240\u6709\u8005\u672A\u63D0\u4F9B\u68C0\u67E5\uFF0C\u5DF2\u963B\u6B62\u65B0\u51C6\u5165\uFF1B\u5386\u53F2\u539F\u751F\u4F1A\u8BDD\u4FDD\u7559\u3002");
    const app = (await this.applications.catalog()).find((row) => row.id === appId);
    if (!app) fail3("migration-required", "\u53D7\u7BA1\u5E94\u7528\u5B9A\u4E49\u6682\u4E0D\u53EF\u7528\uFF0C\u539F\u8D44\u6599\u4FDD\u7559\u3002");
    this.ensureOwner(appId, entry, app.version);
    for (const baseline of baselines) {
      const inspection = await this.inspection(entry, baseline.instanceId);
      this.ensureOwner(appId, entry, app.version);
      if (app.version !== baseline.applicationVersion || inspection.dataVersion !== baseline.dataVersion) fail3("migration-required", "\u5E94\u7528\u6216\u4E1A\u52A1\u7248\u672C\u4E0E\u5DF2\u786E\u8BA4\u57FA\u7EBF\u4E0D\u540C\uFF0C\u8BF7\u5148\u68C0\u67E5\u8FC1\u79FB\uFF1B\u65B0\u51C6\u5165\u5DF2\u963B\u6B62\u3002");
    }
  }
  async close() {
    this.closed = true;
    await this.pending;
    await this.store.close();
  }
};

// src/framework/migration-host.mjs
function mountMigrationRoutes(ctx2, current2) {
  ctx2.effect(() => ctx2.webServer.register({ kind: "exact", path: "/api/worktable/migrations", handler: async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    }, runtime = current2();
    try {
      if (!runtime?.connection?.admit || !runtime.migrations) return send(503, { code: "unavailable", error: "\u8FC1\u79FB\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF1B\u539F\u8BB0\u5F55\u4FDD\u7559\u3002" });
      const admission = runtime.connection.admit(req);
      if ("rejection" in admission) return send(admission.rejection, { code: "unauthorized", error: "\u8BF7\u767B\u5F55\u5F53\u524DDSH\u3002" });
      const value = await runtime.lifetime.run(async () => {
        if (req.method !== "POST") throw new MigrationError("method-not-allowed", "\u8FC1\u79FB\u5165\u53E3\u4EC5\u652F\u6301POST\u3002", 405);
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new MigrationError("json-required", "\u9700\u8981JSON\u8BF7\u6C42\u3002", 415);
        const text6 = await readRequestText(req, 16384, () => new MigrationError("request-too-large", "\u8FC1\u79FB\u8BF7\u6C42\u8FC7\u5927\u3002", 413), runtime.lifetime.controller.signal);
        let input;
        try {
          input = JSON.parse(text6);
        } catch {
          throw new MigrationError("invalid-request", "JSON\u683C\u5F0F\u65E0\u6548\u3002", 400);
        }
        ;
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new MigrationError("invalid-request", "\u8FC1\u79FB\u8BF7\u6C42\u65E0\u6548\u3002", 400);
        runtime.lifetime.check();
        switch (input.action) {
          case "get":
            return runtime.migrations.get(input.viewId);
          case "adopt":
            return runtime.migrations.adopt(input);
          case "prepare":
            return runtime.migrations.prepare(input);
          case "confirm":
            return runtime.migrations.confirm(input);
          case "discard":
            return runtime.migrations.discard(input);
          case "recover":
            return runtime.migrations.recover(input);
          default:
            throw new MigrationError("unknown-action", "\u4E0D\u652F\u6301\u6B64\u8FC1\u79FB\u52A8\u4F5C\u3002", 400);
        }
      });
      send(200, value);
    } catch (error) {
      send(error.status ?? 500, { code: error.code ?? "migration-failed", error: error.status ? error.message : "\u8FC1\u79FB\u64CD\u4F5C\u4E0D\u53EF\u7528\uFF1B\u539F\u8BB0\u5F55\u4FDD\u7559\uFF0C\u8BF7\u68C0\u67E5\u6240\u5C5E\u5E94\u7528\u3002" });
    }
  } }), "worktable authenticated migration API");
}

// src/framework/compositions.mjs
var missing = () => {
  throw new CompositionError("composition-missing", "\u7EC4\u5408\u5E94\u7528\u4E0D\u5B58\u5728\u3002", 404);
};
var conflict = () => {
  throw new CompositionError("revision-conflict", "\u8349\u7A3F\u5DF2\u6539\u53D8\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002", 409);
};
var later = (next, previous) => {
  const a = next.split(".").map(Number), b = previous.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
};
var CompositionDirectory = class {
  constructor(applications, { validateDependencies = async (recipe) => {
    if (recipe.connections.length || recipe.roles.length) throw new CompositionError("dependency-unavailable", "\u5F53\u524DHost\u65E0\u6CD5\u9A8C\u8BC1\u6570\u636E\u4E0E\u89D2\u8272\uFF0C\u8BF7\u79FB\u9664\u5F15\u7528\u6216\u7B49\u5F85\u670D\u52A1\u6062\u590D\u3002", 503);
  } } = {}) {
    this.applications = applications;
    this.validateDependencies = validateDependencies;
  }
  registerGenerationOwner(owner) {
    if (this.generationOwner || typeof owner?.validate !== "function" || typeof owner?.assert !== "function") throw new CompositionError("generation-owner-invalid", "\u751F\u6210\u542F\u7528\u6240\u6709\u8005\u65E0\u6548\u6216\u91CD\u590D\u3002", 409);
    this.generationOwner = owner;
    return () => {
      if (this.generationOwner === owner) this.generationOwner = null;
    };
  }
  async readState(viewId) {
    await this.applications.pending;
    const data = await this.applications.read(), { instance, composition } = presentationContext(data, viewId);
    const row = data.presentationStates?.find((row2) => row2.instanceId === instance.id);
    const state2 = row ? structuredClone(row) : { instanceId: instance.id, revision: 0, scopes: {} };
    for (const key2 of Object.keys(state2.scopes)) if (!presentationScope(composition.running, key2)) delete state2.scopes[key2];
    return state2;
  }
  updateState({ viewId, expectedRevision, scopeId, filters, selectedId }) {
    const clean = cleanPresentation({ filters, selectedId });
    return this.applications.change((data) => {
      const { instance, composition } = presentationContext(data, viewId);
      this.applications.assertAvailable(data, instance.appId);
      if (!presentationScope(composition.running, scopeId)) throw new CompositionError("scope-missing", "\u8BE5\u6A21\u5757\u6216\u6570\u636E\u6765\u6E90\u5DF2\u79FB\u9664\uFF0C\u8BF7\u5237\u65B0\u3002", 409);
      data.presentationStates ??= [];
      let row = data.presentationStates.find((row2) => row2.instanceId === instance.id);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || (row?.revision ?? 0) !== expectedRevision) conflict();
      if (!row) {
        row = { instanceId: instance.id, revision: 0, scopes: {} };
        data.presentationStates.push(row);
      }
      row.scopes[scopeId] = clean;
      row.revision++;
      data.schema = 4;
      return row;
    });
  }
  async list() {
    await this.applications.pending;
    return structuredClone((await this.applications.read()).compositions ?? []);
  }
  async get(appId) {
    return (await this.list()).find((row) => row.appId === appId) ?? missing();
  }
  save({ appId, expectedRevision, recipe }, beforeCommit) {
    const draft = normalizeRecipe(recipe);
    return this.applications.change((data) => {
      if (typeof appId !== "string" || !/^[a-z][a-z0-9.-]{0,63}$/.test(appId) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new CompositionError("invalid-composition", "\u5E94\u7528\u6807\u8BC6\u6216\u9884\u671F\u7248\u672C\u65E0\u6548\u3002");
      data.compositions ??= [];
      let row = data.compositions.find((row2) => row2.appId === appId);
      if (!row) {
        if (expectedRevision !== 0) conflict();
        if (data.applications.some((app) => app.id === appId) || data.deepApplicationIds?.includes(appId) || this.applications.contributions.has(appId)) throw new CompositionError("application-conflict", "\u5E94\u7528\u6807\u8BC6\u5DF2\u5C5E\u4E8E\u5176\u4ED6\u6765\u6E90\u3002", 409);
        row = { appId, owner: "worktable-compositions", revision: 0 };
        data.compositions.push(row);
      }
      if (row.revision !== expectedRevision) conflict();
      beforeCommit?.(data, row);
      row.draft = draft;
      row.revision++;
      data.schema = data.presentationStates?.length ? 4 : 3;
      return row;
    });
  }
  preview({ appId, expectedRevision }) {
    return this.applications.gate.run(async () => {
      const row = await this.get(appId);
      if (row.revision !== expectedRevision) conflict();
      await this.validateDependencies(row.draft, appId);
      return { appId, revision: row.revision, recipe: structuredClone(row.draft), definition: compositionDefinition({ ...row, running: row.draft }) };
    });
  }
  activate(input) {
    return this.applications.gate.run(async () => {
      const preview = await this.preview(input);
      let instanceId = null;
      if (input.viewId !== void 0) {
        const context = await this.applications.resolveView(input.viewId);
        if (context.instance.appId !== input.appId) throw new CompositionError("instance-context-invalid", "\u542F\u7528\u89C6\u56FE\u4E0D\u5C5E\u4E8E\u6B64\u5E94\u7528\u3002", 403);
        instanceId = context.instance.id;
      }
      const owner = this.generationOwner, planned = instanceId ? pendingGenerated(await this.applications.read(), input.appId, instanceId, preview.recipe) : [];
      if (planned.length && !owner) throw new CompositionError("generation-owner-unavailable", "\u5F85\u542F\u7528\u751F\u6210\u7684\u6240\u6709\u8005\u4E0D\u53EF\u7528\uFF1B\u4FDD\u7559\u8349\u7A3F\u548C\u5F53\u524D\u8FD0\u884C\u7ED3\u679C\u3002", 503);
      for (const binding of planned) await owner.validate(binding, preview.recipe);
      return this.applications.change((data) => {
        const row = data.compositions?.find((row2) => row2.appId === input.appId) ?? missing();
        if (row.revision !== input.expectedRevision) conflict();
        const bindingOnly = instanceId && row.running && JSON.stringify(preview.recipe) === JSON.stringify(row.running) && pendingGenerated(data, input.appId, instanceId, preview.recipe).length > 0;
        if (row.running && !later(preview.recipe.version, row.running.version) && !bindingOnly) throw new CompositionError("version-required", "\u4FEE\u6539\u8FD0\u884C\u914D\u65B9\u524D\u8BF7\u9012\u589E\u7248\u672C\u53F7\u3002", 409);
        if (row.running && row.running.pages[0].id !== preview.recipe.pages[0].id) throw new CompositionError("page-identity-changed", "\u8FD0\u884C\u9996\u9875\u8EAB\u4EFD\u4E0D\u53EF\u66FF\u6362\uFF0C\u8BF7\u4FDD\u7559\u9996\u9875\u5E76\u65B0\u589E\u9875\u9762\u3002", 409);
        if (instanceId) {
          const current2 = pendingGenerated(data, input.appId, instanceId, preview.recipe);
          if (JSON.stringify(current2) !== JSON.stringify(planned) || current2.length && this.generationOwner !== owner) throw new CompositionError("generation-binding-changed", "\u751F\u6210\u53D1\u5E03\u6765\u6E90\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002", 409);
          for (const binding of current2) owner.assert(binding);
        }
        row.running = preview.recipe;
        if (instanceId) publishGenerated(data, input.appId, instanceId, preview.recipe);
        row.revision++;
        data.schema = data.presentationStates?.length ? 4 : 3;
        return row;
      });
    });
  }
};

// src/framework/composition-host.mjs
function mountCompositions(ctx2) {
  let owner = null;
  ctx2.inject(["worktableApplications", "connection", "connection.authentication"], (child) => {
    const lifetime = new RequestLifetime();
    const service = new CompositionDirectory(child.worktableApplications, { validateDependencies: async (recipe, appId) => {
      for (const ref of recipe.connections) {
        const resources = child.get("worktableResources");
        if (!resources) throw new CompositionError("dependency-unavailable", "\u8D44\u6599\u6388\u6743\u670D\u52A1\u6682\u4E0D\u53EF\u7528\u3002", 503);
        await resources.resolve({ viewId: ref.viewId, resourceId: ref.resourceId, action: "read" });
      }
      for (const role of recipe.roles) {
        const capabilities = child.get("worktableCapabilities");
        if (!capabilities) throw new CompositionError("dependency-unavailable", "\u89D2\u8272\u80FD\u529B\u670D\u52A1\u6682\u4E0D\u53EF\u7528\u3002", 503);
        await capabilities.validateRole(role, appId);
      }
    } });
    const runtime = { service, lifetime, connection: child.connection };
    owner = runtime;
    child.provide("worktableCompositions", service);
    child.effect(() => async () => {
      if (owner === runtime) owner = null;
      await lifetime.close(async () => {
      });
    }, "worktable authoring lifetime");
  });
  ctx2.effect(() => ctx2.webServer.register({ kind: "exact", path: "/api/worktable/compositions", handler: async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    };
    const runtime = owner;
    try {
      if (!runtime?.connection?.admit) return send(503, { code: "unavailable", error: "\u5E94\u7528\u642D\u5EFA\u670D\u52A1\u6682\u4E0D\u53EF\u7528\u3002" });
      const admission = runtime.connection.admit(req);
      if ("rejection" in admission) return send(admission.rejection, { code: "unauthorized", error: "\u8BF7\u767B\u5F55\u5F53\u524DDSH\u3002" });
      const value = await runtime.lifetime.run(async () => {
        if (req.method === "GET") return runtime.service.list();
        if (req.method !== "POST") throw new CompositionError("method-not-allowed", "\u6B64\u5165\u53E3\u4EC5\u652F\u6301GET\u548CPOST\u3002", 405);
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new CompositionError("json-required", "\u9700\u8981JSON\u8BF7\u6C42\u3002", 415);
        const text6 = await readRequestText(req, 262144, () => new CompositionError("request-too-large", "\u5E94\u7528\u914D\u7F6E\u8FC7\u5927\u3002", 413), runtime.lifetime.controller.signal);
        let input;
        try {
          input = JSON.parse(text6);
        } catch {
          throw new CompositionError("invalid-request", "JSON\u683C\u5F0F\u65E0\u6548\u3002");
        }
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new CompositionError("invalid-request", "\u8BF7\u6C42\u65E0\u6548\u3002");
        runtime.lifetime.check();
        switch (input.action) {
          case "state-read":
            return runtime.service.readState(input.viewId);
          case "state-save":
            return runtime.service.updateState(input);
          case "get":
            return runtime.service.get(input.appId);
          case "save":
            return runtime.service.save(input);
          case "preview":
            return runtime.service.preview(input);
          case "activate":
            return runtime.service.activate(input);
          default:
            throw new CompositionError("unknown-action", "\u4E0D\u652F\u6301\u6B64\u64CD\u4F5C\u3002");
        }
      });
      send(200, value);
    } catch (error) {
      send(error.status ?? 500, { code: error.code ?? "composition-failed", error: error.status ? error.message : "\u7EC4\u5408\u5E94\u7528\u64CD\u4F5C\u5931\u8D25\uFF1B\u539F\u8BB0\u5F55\u4FDD\u7559\u3002" });
    }
  } }), "worktable authenticated authoring API");
}

// src/sdk.mjs
var PROTOCOL_VERSION = 1;
var features = Object.freeze(["application-registration-v1", "instance-view-v1", "resource-reference-v1", "instance-role-v1", "application-private-capability-v1", "prepared-task-v1", "application-lifecycle-v1", "presentation-components-v1", "composed-authoring-v1", "composition-state-v1", "resource-catalog-v1", "application-migration-v1", "module-generation-v1", "module-generation-recovery-v1", "controlled-web-bridge-v1", "legacy-role-adoption-v1", "native-role-context-v1", "application-task-owner-v1", "host-resource-call-v1", "private-resource-v1", "instance-admission-v1", "task-owner-no-admission-v1", "host-provision-intent-v1", "legacy-role-source-inspection-v1"]);
function describeProtocol() {
  return { protocolVersion: PROTOCOL_VERSION, features: [...features] };
}

// src/framework/resource-host.mjs
import { join as join2 } from "node:path";

// src/framework/resources.mjs
import { randomUUID as randomUUID5 } from "node:crypto";
var fail4 = (code, message, status = 409) => {
  throw new ApplicationError(code, message, status);
};
var ResourceDirectory = class {
  constructor(file, applications, gate = new AdmissionGate()) {
    this.gate = gate;
    this.file = file;
    this.applications = applications;
    this.owners = /* @__PURE__ */ new Map();
    this.pending = Promise.resolve();
    this.closing = false;
    this.inFlight = /* @__PURE__ */ new Set();
    this.store = new ProfileFileStore(file, () => ({ schema: 1, connections: [] }), resourceState);
  }
  async read() {
    if (this.closing) fail4("unavailable", "\u8D44\u6599\u6388\u6743\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503);
    return this.store.read();
  }
  change(operation) {
    if (this.closing) return Promise.reject(new ApplicationError("unavailable", "\u8D44\u6599\u6388\u6743\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503));
    return this.gate.run(() => {
      if (this.closing) fail4("unavailable", "\u8D44\u6599\u6388\u6743\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503);
      return this.changeWithin(operation);
    });
  }
  changeWithin(operation) {
    const task = this.pending.then(async () => {
      const data = await this.read(), value = operation(data);
      await this.store.write(data);
      return structuredClone(value);
    });
    this.pending = task.catch(() => {
    });
    return task;
  }
  close() {
    if (!this.closePromise) {
      this.closing = true;
      this.closePromise = this.gate.run(async () => {
        await this.pending;
        await Promise.allSettled([...this.inFlight]);
        await this.store.close();
      });
    }
    return this.closePromise;
  }
  register(owner) {
    if (!owner || typeof owner.appId !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(owner.appId) || typeof owner.resourceId !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(owner.resourceId) || typeof owner.read !== "function" || !Array.isArray(owner.actions) || owner.actions.length > 32 || owner.actions.some((action) => typeof action !== "string" || action === "read" || !/^[a-z][a-z0-9.-]{0,79}$/.test(action)) || owner.actions.length > 0 && typeof owner.mutate !== "function") fail4("invalid-resource", "\u8D44\u6E90\u58F0\u660E\u65E0\u6548\u3002");
    if (owner.descriptor !== void 0 && (!owner.descriptor || typeof owner.descriptor.title !== "string" || !owner.descriptor.title.trim() || owner.descriptor.title.length > 200 || owner.descriptor.recordsField !== void 0 && (typeof owner.descriptor.recordsField !== "string" || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(owner.descriptor.recordsField)))) fail4("invalid-descriptor", "\u8D44\u6E90\u5C55\u793A\u5143\u6570\u636E\u65E0\u6548\u3002");
    const key2 = owner.appId + ":" + owner.resourceId;
    if (this.owners.has(key2)) fail4("resource-conflict", "\u8D44\u6E90\u5DF2\u6CE8\u518C\u3002");
    const entry = { ...owner, actions: [...owner.actions] };
    this.owners.set(key2, entry);
    return () => {
      if (this.owners.get(key2) === entry) this.owners.delete(key2);
    };
  }
  async context(viewId) {
    if (typeof viewId !== "string") fail4("instance-context-required", "\u8BF7\u4ECE\u5DF2\u767B\u8BB0\u7684\u5E94\u7528\u89C6\u56FE\u8BBF\u95EE\u6570\u636E\u3002", 403);
    const context = await this.applications.resolveView(viewId);
    if (context.application.kind !== "deep") fail4("deep-context-required", "\u666E\u901A\u7F51\u9875\u6CA1\u6709\u5E94\u7528\u6570\u636E\u6743\u9650\u3002", 403);
    await this.applications.assertReadiness?.(context.instance.appId);
    return context;
  }
  async catalog() {
    const snapshot = await this.applications.snapshot();
    const rows = [];
    for (const view of snapshot.views) {
      const instance = snapshot.instances.find((row) => row.id === view.instanceId), app = snapshot.applications.find((row) => row.id === instance?.appId);
      if (app?.kind !== "deep" || app.enabled === false) continue;
      try {
        await this.applications.assertInstanceReady?.(instance.id);
      } catch {
        continue;
      }
      for (const owner of this.owners.values()) if (owner.appId === app.id && owner.shareable !== false) rows.push({ appId: app.id, appTitle: app.title, instanceId: instance.id, projectId: instance.projectId, viewId: view.id, resourceId: owner.resourceId, ...owner.descriptor ? { descriptor: { title: owner.descriptor.title, ...owner.descriptor.recordsField ? { recordsField: owner.descriptor.recordsField } : {} } } : {} });
    }
    return structuredClone(rows);
  }
  async snapshot() {
    await this.pending;
    return structuredClone(await this.read());
  }
  async connection({ viewId, ownerViewId, resourceId }) {
    if (typeof resourceId !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(resourceId)) fail4("invalid-resource", "\u8BF7\u9009\u62E9\u6709\u6548\u8D44\u6599\u3002", 400);
    const { instance: consumer } = await this.context(viewId), { instance: owner } = await this.context(ownerViewId);
    await this.pending;
    const rows = (await this.read()).connections.filter((row) => row.consumerInstanceId === consumer.id && row.consumerAppId === consumer.appId && row.resourceId === resourceId), active = rows.find((row) => row.status === "active");
    if (active && active.ownerInstanceId !== owner.id) return { status: "different-source", connection: null };
    const selected = rows.filter((row) => row.ownerInstanceId === owner.id && row.ownerAppId === owner.appId).at(-1);
    return selected ? { status: selected.status, connection: { id: selected.id, revision: selected.revision, allowedActions: [...selected.allowedActions], status: selected.status } } : { status: consumer.id === owner.id ? "owned" : "none", connection: null };
  }
  async share({ ownerViewId, consumerInstanceId, resourceId }) {
    const { instance: owner } = await this.context(ownerViewId), snapshot = await this.applications.snapshot();
    const consumer = snapshot.instances.find((row) => row.id === consumerInstanceId);
    if (!consumer || !snapshot.applications.some((app) => app.id === consumer.appId && app.kind === "deep")) fail4("instance-missing", "\u76EE\u6807\u6DF1\u5EA6\u5B9E\u4F8B\u4E0D\u53EF\u7528\u3002");
    await this.applications.assertReadiness?.(consumer.appId);
    await this.applications.assertInstanceReady?.(consumer.id, true);
    if (owner.id === consumer.id) fail4("invalid-reference", "\u8BF7\u9009\u62E9\u5176\u4ED6\u6D88\u8D39\u5B9E\u4F8B\u3002");
    if (!this.owners.has(owner.appId + ":" + resourceId)) fail4("owner-unavailable", "\u8D44\u6E90\u6240\u5C5E\u5E94\u7528\u4E0D\u53EF\u7528\u3002", 503);
    if (this.owners.get(owner.appId + ":" + resourceId).shareable === false) fail4("private-resource", "\u6B64\u8D44\u6E90\u4EC5\u9650\u6240\u5C5E\u5B9E\u4F8B\u4F7F\u7528\u3002", 403);
    return this.change((data) => {
      if (data.connections.some((row2) => row2.consumerInstanceId === consumer.id && row2.resourceId === resourceId && row2.status === "active")) fail4("reference-exists", "\u6B64\u5B9E\u4F8B\u5DF2\u6709\u8D44\u6599\u5F15\u7528\uFF0C\u8BF7\u5148\u64A4\u9500\u3002");
      const row = { id: randomUUID5(), ownerAppId: owner.appId, ownerInstanceId: owner.id, consumerAppId: consumer.appId, consumerInstanceId: consumer.id, resourceId, revision: 1, allowedActions: ["read"], status: "active" };
      data.connections.push(row);
      return row;
    });
  }
  async assertConnectionReady(id4) {
    await this.pending;
    const row = (await this.read()).connections.find((item) => item.id === id4);
    if (row) {
      await this.applications.assertInstanceReady?.(row.ownerInstanceId);
      await this.applications.assertInstanceReady?.(row.consumerInstanceId);
    }
  }
  async permissions(id4, revision2, actions) {
    await this.assertConnectionReady(id4);
    return this.change((data) => {
      const row = data.connections.find((item) => item.id === id4);
      if (!row) fail4("reference-missing", "\u5171\u4EAB\u5F15\u7528\u4E0D\u5B58\u5728\u3002");
      if (row.revision !== revision2) fail4("revision-conflict", "\u5171\u4EAB\u914D\u7F6E\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u3002");
      if (row.status !== "active") fail4("revoked", "\u5171\u4EAB\u5DF2\u64A4\u9500\u3002", 403);
      const owner = this.owners.get(row.ownerAppId + ":" + row.resourceId);
      if (!owner) fail4("owner-unavailable", "\u8D44\u6E90\u6240\u5C5E\u5E94\u7528\u4E0D\u53EF\u7528\u3002", 503);
      if (!Array.isArray(actions) || !actions.includes("read") || actions.some((action) => action !== "read" && !owner.actions.includes(action))) fail4("action-denied", "\u6B64\u8D44\u6E90\u4E0D\u652F\u6301\u6240\u9009\u52A8\u4F5C\u3002", 403);
      row.allowedActions = [...new Set(actions)];
      row.revision++;
      return row;
    });
  }
  async revoke(id4, revision2) {
    await this.assertConnectionReady(id4);
    return this.change((data) => {
      const row = data.connections.find((item) => item.id === id4);
      if (!row) fail4("reference-missing", "\u5171\u4EAB\u5F15\u7528\u4E0D\u5B58\u5728\u3002");
      if (row.revision !== revision2) fail4("revision-conflict", "\u5171\u4EAB\u914D\u7F6E\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u3002");
      row.status = "revoked";
      row.revision++;
      return row;
    });
  }
  async resolve({ viewId, resourceId, action = "read", expectedConnectionRevision }) {
    const { instance } = await this.context(viewId);
    await this.pending;
    const data = await this.read();
    const candidates = data.connections.filter((row2) => row2.consumerInstanceId === instance.id && row2.resourceId === resourceId), row = candidates.find((item) => item.status === "active") ?? candidates.at(-1);
    if (row) {
      if (row.consumerAppId !== instance.appId) fail4("instance-mismatch", "\u5171\u4EAB\u5B9E\u4F8B\u5F52\u5C5E\u4E0D\u5339\u914D\u3002", 403);
      if (row.status !== "active") fail4("revoked", "\u5171\u4EAB\u5DF2\u64A4\u9500\uFF1B\u540E\u7EED\u8BFB\u53D6\u4E0E\u5199\u5165\u5DF2\u963B\u6B62\uFF0C\u5DF2\u53D1\u9001\u7684AI\u5386\u53F2\u4FDD\u7559\u3002", 403);
      if (!row.allowedActions.includes(action)) fail4("action-denied", "\u6B64\u5171\u4EAB\u8D44\u6599\u4E3A\u53EA\u8BFB\uFF0C\u5C1A\u672A\u8BB8\u53EF\u6B64\u5199\u5165\u52A8\u4F5C\u3002", 403);
      if (expectedConnectionRevision !== void 0 && expectedConnectionRevision !== row.revision) fail4("stale-reference", "\u5171\u4EAB\u6743\u9650\u6216\u6765\u6E90\u5DF2\u6539\u53D8\uFF0C\u8BF7\u5237\u65B0\u3002");
      if (action !== "read" && expectedConnectionRevision !== row.revision) fail4("stale-reference", "\u5199\u5165\u9700\u8981\u5F53\u524D\u5171\u4EAB\u7248\u672C\u3002");
      const ownerInstance = (await this.applications.snapshot()).instances.find((item) => item.id === row.ownerInstanceId && item.appId === row.ownerAppId);
      if (!ownerInstance) fail4("instance-missing", "\u8D44\u6599\u6240\u5C5E\u5B9E\u4F8B\u4E0D\u5B58\u5728\u3002");
      await this.applications.assertReadiness?.(ownerInstance.appId);
      await this.applications.assertInstanceReady?.(ownerInstance.id, true);
      const handler2 = this.owners.get(row.ownerAppId + ":" + resourceId);
      if (!handler2) fail4("owner-unavailable", "\u8D44\u6E90\u6240\u5C5E\u5E94\u7528\u4E0D\u53EF\u7528\uFF1B\u6570\u636E\u4FDD\u7559\u3002", 503);
      if (handler2.shareable === false) fail4("private-resource", "\u6B64\u8D44\u6E90\u4EC5\u9650\u6240\u5C5E\u5B9E\u4F8B\u4F7F\u7528\u3002", 403);
      if (action !== "read" && !handler2.actions.includes(action)) fail4("action-denied", "\u6240\u5C5E\u5E94\u7528\u5DF2\u505C\u6B62\u63D0\u4F9B\u6B64\u52A8\u4F5C\uFF0C\u8BF7\u91CD\u65B0\u914D\u7F6E\u6388\u6743\u3002", 403);
      return { handler: handler2, ownerInstanceId: row.ownerInstanceId, connection: row };
    }
    const handler = this.owners.get(instance.appId + ":" + resourceId);
    if (!handler) fail4("owner-unavailable", "\u8D44\u6E90\u6240\u5C5E\u5E94\u7528\u4E0D\u53EF\u7528\u3002", 503);
    if (action !== "read" && !handler.actions.includes(action)) fail4("action-denied", "\u4E0D\u652F\u6301\u6B64\u52A8\u4F5C\u3002", 403);
    return { handler, ownerInstanceId: instance.id, connection: null };
  }
  async captureTaskContexts(viewId, references) {
    if (!Array.isArray(references) || references.length > 8) fail4("context-invalid", "\u6700\u591A\u9644\u52A08\u7EC4\u5E94\u7528\u8D44\u6599\u3002");
    const rows = [];
    for (const reference of references) {
      if (!reference || typeof reference.resourceId !== "string" || Object.keys(reference).some((key2) => !["resourceId", "selection"].includes(key2)) || JSON.stringify(reference).length > 4096) fail4("context-invalid", "\u8D44\u6599\u5F15\u7528\u683C\u5F0F\u65E0\u6548\u3002");
      const start = await this.resolve({ viewId, resourceId: reference.resourceId, action: "read" });
      if (typeof start.handler.taskContext !== "function" || typeof start.handler.withTaskLease !== "function") fail4("context-unsupported", "\u6B64\u5E94\u7528\u5C1A\u672A\u63D0\u4F9BAI\u4E0A\u4E0B\u6587\u534F\u8BAE\u3002");
      const value = await start.handler.read(start.ownerInstanceId), block = await start.handler.taskContext(value, reference.selection);
      if (typeof block?.title !== "string" || typeof block?.text !== "string" || block.text.length > 16e3 || typeof value.revision !== "string") fail4("context-invalid", "\u5E94\u7528\u8FD4\u56DE\u7684AI\u4E0A\u4E0B\u6587\u65E0\u6548\u6216\u8FC7\u957F\u3002");
      const current2 = await this.resolve({ viewId, resourceId: reference.resourceId, action: "read" });
      if (current2.handler !== start.handler || current2.connection?.id !== start.connection?.id || current2.connection?.revision !== start.connection?.revision) fail4("stale-reference", "\u8D44\u6599\u6765\u6E90\u5DF2\u6539\u53D8\u3002");
      const metadata = { ownerAppId: start.handler.appId, ownerInstanceId: start.ownerInstanceId, resourceId: reference.resourceId, resourceRevision: value.revision, grantId: start.connection?.id ?? null, grantRevision: start.connection?.revision ?? null, selection: reference.selection ?? null };
      rows.push({ id: reference.resourceId + ":" + rows.length, title: block.title, text: block.text, reference: structuredClone(reference), metadata, fingerprint: JSON.stringify([metadata, block.title, block.text]) });
    }
    if (rows.reduce((size, row) => size + row.text.length, 0) > 32e3) fail4("context-too-large", "\u8D44\u6599\u4E0A\u4E0B\u6587\u8FC7\u591A\uFF0C\u8BF7\u51CF\u5C11\u9009\u62E9\u3002");
    return rows;
  }
  withTaskLease(viewId, references, operation) {
    return this.gate.run(async () => {
      const owners = /* @__PURE__ */ new Map();
      for (const ref of references) {
        const { handler } = await this.resolve({ viewId, resourceId: ref.resourceId, action: "read" });
        if (typeof handler.withTaskLease !== "function") fail4("context-unsupported", "\u5E94\u7528\u6CA1\u6709\u53D7\u63A7AI\u4E0A\u4E0B\u6587\u63A5\u7F1D\u3002");
        owners.set(handler.withTaskLease, handler);
      }
      const ordered = [...owners.values()].sort((a, b) => (a.appId + ":" + a.resourceId).localeCompare(b.appId + ":" + b.resourceId));
      const take = (index) => {
        if (index === ordered.length) return operation();
        const acquire = ordered[index].withTaskLease;
        return acquire(() => take(index + 1));
      };
      return take(0);
    });
  }
  call(input) {
    if (this.closing) return Promise.reject(new ApplicationError("unavailable", "\u8D44\u6599\u6388\u6743\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002", 503));
    const task = this.callWithin(input);
    this.inFlight.add(task);
    void task.finally(() => this.inFlight.delete(task)).catch(() => {
    });
    return task;
  }
  async callWithin(input) {
    const start = await this.resolve(input);
    const authorize = async () => {
      const current2 = await this.resolve(input);
      if (current2.handler !== start.handler || current2.connection?.id !== start.connection?.id || current2.connection?.revision !== start.connection?.revision) fail4("stale-reference", "\u8D44\u6599\u5F15\u7528\u5DF2\u6539\u53D8\uFF0C\u8BF7\u5237\u65B0\u3002");
    };
    const value = input.action === "read" ? await start.handler.read(start.ownerInstanceId, input.payload) : await start.handler.mutate(start.ownerInstanceId, input.action, input.payload, input.expectedRevision, authorize);
    if (input.action === "read") await authorize();
    else {
      try {
        await authorize();
      } catch (error) {
        return { value: null, connection: null, committed: true, accessError: error.code, notice: "\u5199\u5165\u5DF2\u63D0\u4EA4\uFF1B\u8D44\u6599\u6743\u9650\u968F\u540E\u6539\u53D8\uFF0C\u5DF2\u505C\u6B62\u8FD4\u56DE\u8D44\u6599\u3002\u8BF7\u5237\u65B0\u786E\u8BA4\u6240\u5C5E\u5B9E\u4F8B\u8BB0\u5F55\u3002" };
      }
    }
    return { value, connection: start.connection, committed: input.action !== "read" };
  }
};

// src/framework/resource-host.mjs
function mountResources(ctx2) {
  let owner;
  ctx2.inject(["worktableApplications", "profileContext", "connection", "connection.authentication", "worktableAdmission"], (child) => {
    if (!child.worktableApplications || !child.profileContext?.dir) return;
    const owned = new ResourceDirectory(join2(child.profileContext.dir, "worktable-platform", "resources.v1.json"), child.worktableApplications, child.worktableAdmission);
    const runtime = { service: owned, connection: child.connection, lifetime: new RequestLifetime() };
    owner = runtime;
    child.provide("worktableResources", owned);
    child.effect(() => async () => {
      if (owner === runtime) owner = null;
      await runtime.lifetime.close(() => owned.close());
    }, "worktable resource lifetime");
  });
  ctx2.effect(() => ctx2.webServer.register({ kind: "exact", path: "/api/worktable/resources", handler: async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const runtime = owner;
    try {
      if (!runtime?.service || !runtime.connection?.admit) return send(503, { error: "\u6570\u636E\u6388\u6743\u670D\u52A1\u4E0D\u53EF\u7528\uFF1B\u8D44\u6599\u4FDD\u7559\u3002" });
      const admission = runtime.connection.admit(req);
      if ("rejection" in admission) return send(admission.rejection, { error: "\u8BF7\u767B\u5F55\u5F53\u524DDSH\u5B9E\u4F8B\u3002" });
      await runtime.lifetime.run(async () => {
        const { service } = runtime;
        if (req.method !== "POST") return send(405, { error: "POST required" });
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, { error: "JSON required" });
        const text6 = await readRequestText(req, 16384, () => new ApplicationError("request-too-large", "\u8BF7\u6C42\u8FC7\u5927\u3002", 413), runtime.lifetime.controller.signal);
        let body;
        try {
          body = JSON.parse(text6);
        } catch {
          throw new ApplicationError("invalid-request", "JSON\u65E0\u6548\u3002");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApplicationError("invalid-request", "\u8BF7\u6C42\u65E0\u6548\u3002");
        runtime.lifetime.check();
        let result;
        switch (body.operation) {
          case "catalog":
            result = await service.catalog();
            break;
          case "snapshot":
            result = await service.snapshot();
            break;
          case "connection": {
            if (Object.keys(body).some((key2) => !["operation", "viewId", "ownerViewId", "resourceId"].includes(key2))) throw new ApplicationError("invalid-request", "\u8D44\u6599\u6743\u9650\u53EA\u80FD\u67E5\u8BE2\u5F53\u524D\u89C6\u56FE\u53CA\u6240\u9009\u6765\u6E90\u3002", 403);
            result = await service.connection(body);
            break;
          }
          case "share":
            result = await service.share(body);
            break;
          case "permissions":
            result = await service.permissions(body.id, body.revision, body.allowedActions);
            break;
          case "revoke":
            result = await service.revoke(body.id, body.revision);
            break;
          case "call": {
            if (Object.keys(body).some((key2) => !["operation", "viewId", "resourceId", "action", "payload", "expectedRevision", "expectedConnectionRevision"].includes(key2))) throw new ApplicationError("invalid-request", "\u4E0D\u80FD\u5728\u6570\u636E\u8BF7\u6C42\u4E2D\u6307\u5B9A\u4EFB\u610F\u5B9E\u4F8B\u6216\u6240\u5C5E\u5E94\u7528\u3002", 403);
            result = await service.call(body);
            break;
          }
          default:
            throw new ApplicationError("unknown-action", "\u4E0D\u652F\u6301\u6B64\u6570\u636E\u64CD\u4F5C\u3002");
        }
        send(200, result);
      });
    } catch (error) {
      send(error.status ?? 409, { code: error.code ?? "resource-failed", error: error.message ?? "\u6570\u636E\u64CD\u4F5C\u5931\u8D25\u3002" });
    }
  } }), "worktable authenticated data resources");
}

// src/framework/host.mjs
import { join as join3, isAbsolute as isAbsolute2 } from "node:path";
function protectWorktableRoutes(ctx2, server) {
  function rejection(req) {
    let connection;
    try {
      connection = ctx2.get?.("connection");
    } catch {
    }
    if (!connection?.admit) return 503;
    const result = connection.admit(req);
    return "rejection" in result ? result.rejection : null;
  }
  return {
    register(route) {
      if (route.path === "/api/worktable/health" || route.path === "/api/worktable/template") return server.register(route);
      return server.register({ ...route, handler: async (req, res) => {
        const status = rejection(req);
        if (status) {
          res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
          res.end(JSON.stringify({ error: status === 503 ? "\u5F53\u524D\u5BBF\u4E3B\u7F3A\u5C11\u516C\u5F00\u8BA4\u8BC1\u63A5\u53E3\uFF0C\u6587\u4EF6\u4E0E\u5DE5\u5177\u8BBF\u95EE\u4E0D\u53EF\u7528\u3002" : "\u8BF7\u4F7F\u7528\u5DF2\u767B\u5F55\u7684DSH\u5DE5\u4F5C\u53F0\u8BBF\u95EE\u6B64\u529F\u80FD\u3002" }));
          return;
        }
        return route.handler(req, res);
      } });
    },
    ...typeof server.registerUpgrade === "function" ? { registerUpgrade(route) {
      return server.registerUpgrade({ ...route, handler: (req, socket, head) => {
        const status = rejection(req);
        if (status) {
          socket.end("HTTP/1.1 " + status + " Forbidden\r\nConnection: close\r\n\r\n");
          return;
        }
        return route.handler(req, socket, head);
      } });
    } } : {}
  };
}
function mountApplications(ctx2) {
  const gate = new AdmissionGate();
  mountResources(ctx2);
  mountCompositions(ctx2);
  mountWebBridge(ctx2);
  let owner = null, closing = false;
  mountMigrationRoutes(ctx2, () => closing ? null : owner);
  ctx2.inject(["profileContext", "connection", "connection.authentication"], (platformCtx) => {
    const profile = platformCtx.profileContext;
    if (!profile?.dir || !isAbsolute2(profile.dir)) return;
    const owned = new ApplicationDirectory(join3(profile.dir, "worktable-platform", "applications.v1.json"), { gate });
    const migrations = new MigrationDirectory(join3(profile.dir, "worktable-platform", "migrations.v1.json"), owned, { gate });
    owned.setReadinessGuard((appId) => migrations.assertReady(appId));
    const runtime = { service: owned, migrations, connection: platformCtx.connection, lifetime: new RequestLifetime() };
    owner = runtime;
    platformCtx.provide("worktableMigrations", migrations);
    platformCtx.provide("worktableAdmission", gate);
    platformCtx.provide("worktableApplications", owned);
    platformCtx.provide("worktableProtocol", Object.freeze({ describe: describeProtocol }));
    platformCtx.effect(() => async () => {
      if (owner === runtime) owner = null;
      await runtime.lifetime.close(async () => {
        const errors = [];
        try {
          await migrations.close();
        } catch (error) {
          errors.push(error);
        }
        try {
          await owned.close();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length) throw new AggregateError(errors, "\u5E94\u7528\u4E0E\u8FC1\u79FB\u72B6\u6001\u5173\u95ED\u5931\u8D25");
      });
    }, "worktable: release application service");
  });
  const dispose = ctx2.webServer.register({ kind: "exact", path: "/api/worktable/applications", handler: async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const runtime = owner;
    try {
      if (closing || !runtime?.connection?.admit) return send(503, { code: "host-capability-missing", error: "\u5E94\u7528\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u539F\u8BB0\u5F55\u4FDD\u7559\u3002" });
      const admitted = runtime.connection.admit(req);
      if ("rejection" in admitted) return send(admitted.rejection, { code: "unauthorized", error: "\u8BF7\u5148\u767B\u5F55\u5F53\u524DDSH\u5B9E\u4F8B\u3002" });
      const value = await runtime.lifetime.run(async () => {
        const service = runtime.service;
        if (req.method === "GET") return service.snapshot();
        if (req.method !== "POST") throw new ApplicationError("method-not-allowed", "\u6B64\u5165\u53E3\u4EC5\u652F\u6301GET\u548CPOST\u3002", 405);
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new ApplicationError("json-required", "\u5E94\u7528\u64CD\u4F5C\u9700\u8981JSON\u8BF7\u6C42\u3002", 415);
        const text6 = await readRequestText(req, 65536, () => new ApplicationError("request-too-large", "\u5E94\u7528\u8BF7\u6C42\u8FC7\u5927\u3002", 413), runtime.lifetime.controller.signal);
        let body;
        try {
          body = JSON.parse(text6);
        } catch {
          throw new ApplicationError("invalid-request", "\u5E94\u7528\u8BF7\u6C42\u683C\u5F0F\u65E0\u6548\u3002");
        }
        ;
        runtime.lifetime.check();
        switch (body.action) {
          case "register":
            try {
              websiteEntry(body.application?.url, new URL("http://" + req.headers.host).origin);
            } catch (error) {
              throw new ApplicationError("unsafe-entry", error.message);
            }
            return service.register(body.application);
          case "create":
            return service.createInstance(body.appId, body.projectId ?? null);
          case "lifecycle":
            return service.setEnabled(body.appId, body.enabled, body.revision);
          case "latest":
            return service.latest(body.appId, body.projectId ?? null);
          case "attach":
            if (typeof body.projectId !== "string" || !body.projectId.trim()) throw new ApplicationError("invalid-project", "\u8BF7\u9009\u62E9\u5173\u8054\u9879\u76EE\u3002");
            return service.attach(body.instanceId, body.projectId, body.revision);
          case "view":
            return service.createView(body.instanceId, body.viewType ?? "page");
          case "resume":
            return service.resume(body.instanceId);
          case "resolve":
            return service.resolveView(body.viewId);
          default:
            throw new ApplicationError("unknown-action", "\u5E94\u7528\u64CD\u4F5C\u4E0D\u53D7\u652F\u6301\u3002");
        }
      });
      send(200, value);
    } catch (error) {
      send(error.status ?? 500, { code: error.code ?? "application-failed", error: error.status ? error.message : "\u5E94\u7528\u64CD\u4F5C\u5931\u8D25\uFF1B\u539F\u8BB0\u5F55\u4FDD\u7559\uFF0C\u8BF7\u91CD\u8BD5\u3002" });
    }
  } });
  ctx2.effect(() => () => {
    closing = true;
    dispose();
  }, "worktable: authenticated applications API");
  return owner?.service ?? null;
}

// src/framework/task-host.mjs
import { join as join4 } from "node:path";

// src/framework/tasks.mjs
import { randomUUID as randomUUID7 } from "node:crypto";

// src/framework/roles.mjs
import { isAbsolute as isAbsolute4 } from "node:path";
import { randomUUID as randomUUID6 } from "node:crypto";

// src/framework/role-adoption.mjs
import { createHash as createHash2 } from "node:crypto";
import { isAbsolute as isAbsolute3 } from "node:path";
var digest = (value) => createHash2("sha256").update(JSON.stringify(value)).digest("hex");
var keyOf = (instanceId, roleId) => JSON.stringify([instanceId, roleId]);
var text4 = (value) => typeof value === "string" && value.length > 0 && value.length <= 4096;
var session = (row) => ({ sessionId: row.sessionId, presetId: row.presetId, creation: { cwd: row.creation.cwd } });
var RoleAdoptions = class {
  constructor(directory, reject3) {
    this.directory = directory;
    this.reject = reject3;
    this.owners = /* @__PURE__ */ new Map();
  }
  contribute(appId, inspector) {
    if (this.directory.closing) this.reject("unavailable", "\u89D2\u8272\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002");
    const definitions = this.directory.roles.get(appId);
    if (!definitions || typeof inspector?.inspect !== "function" || this.owners.has(appId)) this.reject("legacy-owner-invalid", "\u65E7\u7ED1\u5B9A\u68C0\u67E5\u5668\u9700\u8981\u6709\u6548\u4E14\u552F\u4E00\u7684\u5E94\u7528\u89D2\u8272\u6240\u6709\u8005\u3002");
    const owner = { inspector, definitions, active: true };
    this.owners.set(appId, owner);
    return () => {
      owner.active = false;
      if (this.owners.get(appId) === owner) this.owners.delete(appId);
      return this.directory.pending.then(() => {
      });
    };
  }
  assertOwner(appId, owner) {
    if (!owner?.active || this.owners.get(appId) !== owner || this.directory.roles.get(appId) !== owner.definitions) this.reject("legacy-source-unavailable", "\u65E7\u7ED1\u5B9A\u68C0\u67E5\u5668\u5DF2\u7ED3\u675F\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\uFF1B\u539F\u8BB0\u5F55\u4FDD\u7559\u3002");
  }
  close() {
    for (const owner of this.owners.values()) owner.active = false;
    this.owners.clear();
  }
  source(value, sourceKey, roleId) {
    if (!value || value.sourceKey !== sourceKey || value.roleId !== roleId || !text4(value.revision) || !["ready", "intent"].includes(value.phase) || !text4(value.sessionId) || !text4(value.presetId) || !isAbsolute3(value.creation?.cwd ?? "") || value.previousSessions !== void 0 && !Array.isArray(value.previousSessions) || value.previousSessionIds !== void 0 && !Array.isArray(value.previousSessionIds) || value.previousSessions === void 0 && value.previousSessionIds === void 0 || (value.previousSessions?.length ?? value.previousSessionIds?.length) > 256 || value.selectedPreset !== void 0 && typeof value.selectedPreset !== "boolean") this.reject("legacy-source-invalid", "\u65E7\u7ED1\u5B9A\u7F3A\u5C11\u53EF\u9A8C\u8BC1\u7684\u8EAB\u4EFD\u3001\u76EE\u5F55\u3001\u9636\u6BB5\u6216\u6765\u6E90\u7248\u672C\u3002");
    const previous = (value.previousSessions ?? []).map((row) => {
      if (!text4(row?.sessionId) || !text4(row.presetId) || !isAbsolute3(row.creation?.cwd ?? "")) this.reject("legacy-history-invalid", "\u5386\u53F2\u4F1A\u8BDD\u7F3A\u5C11\u72EC\u7ACB\u7684Agent\u6216\u76EE\u5F55\u8BC1\u636E\uFF0C\u672A\u63A5\u7BA1\u3002");
      return session(row);
    });
    const raw = value.previousSessionIds;
    if (raw && (raw.length > 256 || raw.some((id4) => !text4(id4)) || value.previousSessions !== void 0 && JSON.stringify(raw) !== JSON.stringify(previous.map((row) => row.sessionId)))) this.reject("legacy-history-invalid", "\u5386\u53F2\u4F1A\u8BDD\u8EAB\u4EFD\u5217\u8868\u51B2\u7A81\u6216\u65E0\u6548\u3002");
    const ids = [value.sessionId, ...raw ?? previous.map((row) => row.sessionId)];
    if (new Set(ids).size !== ids.length) this.reject("legacy-history-invalid", "\u65E7\u7ED1\u5B9A\u5305\u542B\u91CD\u590D\u7684\u5F53\u524D\u6216\u5386\u53F2\u4F1A\u8BDD\u8EAB\u4EFD\u3002");
    return { sourceKey, revision: value.revision, roleId, ...session(value), phase: value.phase, selectedPreset: value.selectedPreset ?? false, previousSessions: previous, ...raw ? { previousSessionIds: [...raw] } : {}, ...value.agent ? { agent: structuredClone(value.agent) } : {} };
  }
  async inspectTrusted(appId, roleId, sourceKey, target) {
    const directory = this.directory;
    if (!text4(sourceKey)) this.reject("legacy-source-invalid", "\u65E7\u7ED1\u5B9A\u6765\u6E90\u6807\u8BC6\u65E0\u6548\u3002");
    await directory.applications.assertEnabled?.(appId);
    const owner = this.owners.get(appId);
    this.assertOwner(appId, owner);
    const definition = owner.definitions.find((row) => row.id === roleId);
    if (!definition) this.reject("role-unavailable", "\u5E94\u7528\u672A\u58F0\u660E\u6B64\u89D2\u8272\u3002");
    let inspected;
    try {
      if (target) inspected = await owner.inspector.inspect(sourceKey, target);
      else {
        if (typeof owner.inspector.inspectSource !== "function") this.reject("legacy-source-unavailable", "\u65E7\u7ED1\u5B9A\u68C0\u67E5\u5668\u672A\u63D0\u4F9B\u65E0\u76EE\u6807\u53EA\u8BFB\u68C0\u67E5\u80FD\u529B\u3002");
        inspected = await owner.inspector.inspectSource(sourceKey, { roleId });
      }
    } catch {
      this.reject("legacy-source-unavailable", "\u65E7\u7ED1\u5B9A\u6765\u6E90\u6682\u4E0D\u53EF\u8BFB\uFF0C\u672A\u6267\u884C\u63A5\u7BA1\u3002");
    }
    this.assertOwner(appId, owner);
    const source = this.source(inspected, sourceKey, roleId);
    if (source.previousSessionIds) {
      if (typeof directory.authority.hydrateLegacy !== "function") this.reject("legacy-validation-unavailable", "\u5F53\u524D\u5BBF\u4E3B\u7F3A\u5C11\u5386\u53F2\u8EAB\u4EFD\u516C\u5F00\u8BFB\u53D6\u80FD\u529B\u3002");
      const hydrated = [];
      for (const id4 of source.previousSessionIds) {
        const actual = await directory.authority.hydrateLegacy(id4);
        const declared = source.previousSessions.find((row) => row.sessionId === id4);
        if (declared && (declared.presetId !== actual.presetId || declared.creation.cwd !== actual.creation.cwd)) this.reject("legacy-history-invalid", "\u5386\u53F2\u8EAB\u4EFD\u58F0\u660E\u4E0E\u539F\u751F\u4E8B\u5B9E\u51B2\u7A81\u3002");
        hydrated.push(session(actual));
      }
      source.previousSessions = hydrated;
      delete source.previousSessionIds;
    }
    const agent = source.agent ?? definition.agent;
    const capability = await directory.authority.validate({ ...definition, agent, creation: source.creation }, appId);
    if (capability.presetId !== source.presetId) this.reject("legacy-agent-unmapped", "\u65E7Agent\u9009\u62E9\u5C1A\u672A\u6620\u5C04\u5230\u540C\u4E00\u539F\u751F\u9884\u8BBE\uFF0C\u672A\u91CD\u5EFA\u6216\u66FF\u6362\u3002");
    if (typeof directory.authority.validateLegacy !== "function") this.reject("legacy-validation-unavailable", "\u5F53\u524D\u5BBF\u4E3B\u7F3A\u5C11\u65E7\u7ED1\u5B9A\u516C\u5F00\u6821\u9A8C\u80FD\u529B\u3002");
    const evidence = [await directory.authority.validateLegacy(source, { allowMissing: source.phase === "intent" })];
    for (const previous of source.previousSessions) evidence.push(await directory.authority.validateLegacy(previous));
    this.assertOwner(appId, owner);
    return { owner, definition, source, sourceFingerprint: digest(source), inspectionFingerprint: digest({ source, definition, evidence }), evidence };
  }
  async inspect(appId, roleId, sourceKey) {
    try {
      const plan = await this.inspectTrusted(appId, roleId, sourceKey);
      return { status: "ready", fingerprint: plan.inspectionFingerprint, blockers: [], source: { ...plan.source, agent: plan.source.agent ?? plan.definition.agent }, native: plan.evidence };
    } catch (error) {
      return { status: "blocked", fingerprint: null, blockers: [{ code: error.code ?? "legacy-preview-failed", reason: error.code ? error.message : "\u65E7\u7ED1\u5B9A\u65E0\u6CD5\u9A8C\u8BC1\uFF0C\u539F\u8BB0\u5F55\u4FDD\u7559\u3002" }] };
    }
  }
  async prepare(instanceId, roleId, sourceKey) {
    const directory = this.directory;
    const { instance } = await directory.definition(instanceId, roleId, true);
    const plan = await this.inspectTrusted(instance.appId, roleId, sourceKey, { instanceId, roleId });
    const { owner, definition, source, sourceFingerprint, evidence } = plan;
    const state2 = await directory.store.snapshot(), key2 = keyOf(instanceId, roleId);
    const binding = state2.bindings.find((row) => row.key === key2) ?? null;
    if (state2.bindings.some((row) => row.key !== key2 && row.appId === instance.appId && row.adoption?.sourceKey === sourceKey)) this.reject("legacy-source-owned", "\u65E7\u7ED1\u5B9A\u6765\u6E90\u5DF2\u7ECF\u63A5\u7BA1\u5230\u5176\u4ED6\u5B9E\u4F8B\u6216\u89D2\u8272\u3002");
    if (binding && (!binding.adoption || binding.adoption.sourceKey !== sourceKey || binding.adoption.sourceFingerprint !== sourceFingerprint || binding.revision !== binding.adoption.bindingRevision)) this.reject("adoption-binding-changed", "\u76EE\u6807\u89D2\u8272\u5DF2\u6709\u4E0D\u540C\u6216\u66F4\u65B0\u7684\u7ED1\u5B9A\uFF0C\u672A\u8986\u76D6\u539F\u8EAB\u4EFD\u3002");
    const ids = /* @__PURE__ */ new Set([source.sessionId, ...source.previousSessions.map((row) => row.sessionId)]);
    if (state2.bindings.some((row) => row.key !== key2 && [row.sessionId, ...row.previousSessionIds].some((id4) => ids.has(id4)))) this.reject("session-owned", "\u5F53\u524D\u6216\u5386\u53F2\u539F\u751F\u4F1A\u8BDD\u5DF2\u5F52\u5C5E\u5176\u4ED6\u89D2\u8272\u6216\u5B9E\u4F8B\u3002");
    this.assertOwner(instance.appId, owner);
    await directory.applications.assertInstanceReady?.(instanceId, true);
    const fingerprint = binding?.adoption.fingerprint ?? digest({ source, definition, instanceRevision: instance.revision, binding, evidence });
    return { ...plan, instance, binding, fingerprint };
  }
  async preview(instanceId, roleId, sourceKey) {
    try {
      const plan = await this.prepare(instanceId, roleId, sourceKey);
      return { status: plan.binding ? "applied" : "ready", fingerprint: plan.fingerprint, sourceFingerprint: plan.inspectionFingerprint, blockers: [], source: { ...plan.source, agent: plan.source.agent ?? plan.definition.agent }, target: { appId: plan.instance.appId, instanceId, roleId }, native: plan.evidence };
    } catch (error) {
      return { status: "blocked", fingerprint: null, blockers: [{ code: error.code ?? "legacy-preview-failed", reason: error.code ? error.message : "\u65E7\u7ED1\u5B9A\u65E0\u6CD5\u9A8C\u8BC1\uFF0C\u539F\u8BB0\u5F55\u4FDD\u7559\u3002" }] };
    }
  }
  async apply(instanceId, roleId, sourceKey, fingerprint, confirmed) {
    if (confirmed !== true) this.reject("confirmation-required", "\u8BF7\u5148\u786E\u8BA4\u672C\u6B21\u65E7\u7ED1\u5B9A\u63A5\u7BA1\u9884\u89C8\u3002");
    const plan = await this.prepare(instanceId, roleId, sourceKey);
    if (plan.fingerprint !== fingerprint) this.reject("adoption-preview-changed", "\u6765\u6E90\u3001\u539F\u751F\u8EAB\u4EFD\u6216\u76EE\u6807\u5DF2\u53D8\u5316\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\uFF0C\u672A\u8986\u76D6\u65E7\u8BB0\u5F55\u3002");
    if (plan.binding) return structuredClone(plan.binding);
    const { source, instance, definition } = plan, key2 = keyOf(instanceId, roleId);
    const row = { key: key2, instanceId, roleId, appId: instance.appId, agent: source.agent ?? definition.agent, presetId: source.presetId, creation: source.creation, sessionId: source.sessionId, revision: 1, phase: source.phase, selectedPreset: source.selectedPreset, previousSessionIds: source.previousSessions.map((row2) => row2.sessionId), historicalSessions: source.previousSessions, adoption: { sourceKey, sourceRevision: source.revision, sourceFingerprint: plan.sourceFingerprint, fingerprint, bindingRevision: 1 }, ...source.phase === "intent" ? { creationAttempt: "started" } : {} };
    await this.directory.store.change((data) => {
      this.assertOwner(instance.appId, plan.owner);
      if (data.bindings.some((saved) => saved.key === key2)) this.reject("adoption-binding-changed", "\u76EE\u6807\u89D2\u8272\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      const ids = /* @__PURE__ */ new Set([row.sessionId, ...row.previousSessionIds]);
      if (data.bindings.some((saved) => [saved.sessionId, ...saved.previousSessionIds].some((id4) => ids.has(id4)) || saved.appId === row.appId && saved.adoption?.sourceKey === sourceKey)) this.reject("session-owned", "\u65E7\u7ED1\u5B9A\u6216\u4F1A\u8BDD\u5DF2\u7531\u5176\u4ED6\u64CD\u4F5C\u63A5\u7BA1\u3002");
      data.schema = 3;
      data.bindings.push(row);
      return row;
    });
    return structuredClone(row);
  }
  async resolveSession(appId, sessionId, { access = "read" } = {}) {
    const directory = this.directory;
    if (!["read", "write"].includes(access)) this.reject("session-access-invalid", "\u5E94\u7528\u5DE5\u5177\u8BBF\u95EE\u6A21\u5F0F\u65E0\u6548\u3002");
    const binding = (await directory.store.snapshot()).bindings.find((row) => row.appId === appId && (row.sessionId === sessionId || row.previousSessionIds.includes(sessionId)));
    if (!binding) this.reject("session-unbound", "\u8BE5\u539F\u751F\u4F1A\u8BDD\u6CA1\u6709\u6B64\u5E94\u7528\u7684\u53EF\u4FE1\u5B9E\u4F8B\u7ED1\u5B9A\u3002");
    await directory.definition(binding.instanceId, binding.roleId);
    await directory.applications.assertEnabled?.(appId);
    const history = binding.sessionId !== sessionId;
    if (history) {
      if (access === "write") this.reject("history-read-only", "\u5386\u53F2\u4F1A\u8BDD\u53EA\u8BFB\uFF0C\u4E0D\u80FD\u4F5C\u4E3A\u5F53\u524D\u6559\u5B66\u6216\u4FEE\u6539\u5B66\u4E60\u8BB0\u5F55\u7684\u5DE5\u5177\u4E0A\u4E0B\u6587\u3002");
      const evidence = binding.historicalSessions?.find((row) => row.sessionId === sessionId);
      if (!evidence || !directory.authority.validateLegacy) this.reject("history-evidence-missing", "\u5386\u53F2\u4F1A\u8BDD\u7F3A\u5C11\u72EC\u7ACB\u8EAB\u4EFD\u4F9D\u636E\uFF0C\u62D2\u7EDD\u63D0\u4F9B\u5E94\u7528\u5DE5\u5177\u4E0A\u4E0B\u6587\u3002");
      await directory.authority.validateLegacy(evidence);
    } else {
      if (binding.phase !== "ready") this.reject("role-not-ready", "\u65E7\u521B\u5EFA\u4ECD\u5F85\u660E\u786E\u6062\u590D\uFF0C\u4E0D\u80FD\u4F5C\u4E3A\u5F53\u524D\u6559\u5B66\u6216\u5199\u5165\u4F1A\u8BDD\u3002");
      const { unavailable } = await directory.read(binding.instanceId, binding.roleId);
      if (unavailable) this.reject(unavailable.code, unavailable.reason);
    }
    return { appId, instanceId: binding.instanceId, roleId: binding.roleId, sessionId, kind: history ? "history" : "current", readOnly: history };
  }
};

// src/framework/roles.mjs
var RoleError = class extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.status = 409;
  }
};
var reject2 = (code, message) => {
  throw new RoleError(code, message);
};
var keyOf2 = (instanceId, roleId) => JSON.stringify([instanceId, roleId]);
var boundDefinition = (definition, binding) => binding?.adoption ? { ...definition, creation: binding.creation } : definition;
var keepHistory = (row, old) => {
  if (old?.historicalSessions) {
    row.historicalSessions = [...old.historicalSessions, ...old.sessionId !== row.sessionId ? [{ sessionId: old.sessionId, presetId: old.presetId, creation: old.creation }] : []].filter((item) => item.sessionId !== row.sessionId);
    if (old.adoption) row.adoption = old.adoption;
    row.selectedPreset = old.selectedPreset;
  }
  return row;
};
var RoleStore = class {
  static async open(file) {
    const store = new this(file);
    await store.owner.ready();
    return store;
  }
  constructor(file, schemas = [1, 3]) {
    this.owner = new ProfileFileStore(file, () => ({ schema: 1, bindings: [], capabilities: [] }), roleState, schemas);
    this.file = file;
    this.pending = Promise.resolve();
    this.closed = false;
  }
  read() {
    return this.owner.read();
  }
  change(operation) {
    if (this.closed) return Promise.reject(new RoleError("unavailable", "\u89D2\u8272\u6216\u4EFB\u52A1\u72B6\u6001\u5DF2\u5173\u95ED\u3002"));
    const task = this.pending.then(async () => {
      const data = await this.read();
      const result = await operation(data);
      await this.owner.write(data);
      return structuredClone(result);
    });
    this.pending = task.catch(() => {
    });
    return task;
  }
  async snapshot() {
    await this.pending;
    return structuredClone(await this.read());
  }
  close() {
    if (!this.closePromise) {
      this.closed = true;
      this.closePromise = (async () => {
        await this.pending;
        await this.owner.close();
      })();
    }
    return this.closePromise;
  }
};
var RoleDirectory = class {
  constructor(store, applications, authority, gate = new AdmissionGate()) {
    this.gate = gate;
    this.store = store;
    this.applications = applications;
    this.authority = authority;
    this.roles = /* @__PURE__ */ new Map();
    this.pending = Promise.resolve();
    this.closing = false;
    this.adoptions = new RoleAdoptions(this, reject2);
  }
  contributeLegacy(appId, inspector) {
    return this.adoptions.contribute(appId, inspector);
  }
  inspectLegacySource(appId, roleId, sourceKey) {
    return this.serial(() => this.adoptions.inspect(appId, roleId, sourceKey));
  }
  previewAdoption(instanceId, roleId, sourceKey) {
    return this.serial(() => this.adoptions.preview(instanceId, roleId, sourceKey));
  }
  applyAdoption(instanceId, roleId, sourceKey, fingerprint, confirmed) {
    return this.serial(() => this.adoptions.apply(instanceId, roleId, sourceKey, fingerprint, confirmed));
  }
  resolveSession(appId, sessionId, options) {
    return this.serial(() => this.adoptions.resolveSession(appId, sessionId, options));
  }
  contribute(appId, definitions) {
    if (this.roles.has(appId) || !Array.isArray(definitions) || definitions.length > 32) reject2("invalid-role", "\u89D2\u8272\u58F0\u660E\u65E0\u6548\u6216\u91CD\u590D\u3002");
    const ids = /* @__PURE__ */ new Set();
    const rows = definitions.map((row) => {
      if (!/^[a-z][a-z0-9.-]{0,79}$/.test(row.id) || ids.has(row.id) || !row.title || row.agent?.kind !== "agent" || !row.creation || !isAbsolute4(row.creation.cwd)) reject2("invalid-role", "\u89D2\u8272\u9700\u8981\u7A33\u5B9A\u6807\u8BC6\u3001Agent\u4E0E\u660E\u786E\u7EDD\u5BF9\u5DE5\u4F5C\u76EE\u5F55\u3002");
      ids.add(row.id);
      return structuredClone(row);
    });
    this.roles.set(appId, rows);
    return () => {
      if (this.roles.get(appId) === rows) this.roles.delete(appId);
    };
  }
  async definition(instanceId, roleId, allowProvision = false) {
    await this.applications.assertInstanceReady?.(instanceId, allowProvision);
    const snapshot = await this.applications.snapshot();
    const instance = snapshot.instances.find((row) => row.id === instanceId);
    const app = snapshot.applications.find((row) => row.id === instance?.appId);
    if (!instance || app?.kind !== "deep") reject2("instance-unavailable", "\u5E94\u7528\u6216\u5B9E\u4F8B\u4E0D\u53EF\u7528\uFF0C\u89D2\u8272\u8BB0\u5F55\u4FDD\u7559\u3002");
    const definition = (this.roles.get(instance.appId) ?? snapshot.compositions?.find((row) => row.appId === instance.appId)?.running?.roles)?.find((row) => row.id === roleId);
    if (!definition) reject2("role-unavailable", "\u5E94\u7528\u672A\u58F0\u660E\u6B64\u89D2\u8272\u3002");
    return { instance, definition };
  }
  async handoff() {
    const snapshot = await this.store.snapshot();
    return structuredClone(snapshot.bindings.map((row) => ({ appId: row.appId, instanceId: row.instanceId, roleId: row.roleId, phase: row.phase, sessionId: row.sessionId, previousSessionIds: row.previousSessionIds })));
  }
  async list(instanceId) {
    const snapshot = await this.applications.snapshot();
    const instance = snapshot.instances.find((row) => row.id === instanceId);
    if (!instance) reject2("instance-unavailable", "\u5B9E\u4F8B\u4E0D\u5B58\u5728\u3002");
    const result = [];
    for (const row of this.roles.get(instance.appId) ?? snapshot.compositions?.find((row2) => row2.appId === instance.appId)?.running?.roles ?? []) result.push({ ...row, ...await this.read(instanceId, row.id) });
    return structuredClone(result);
  }
  async read(instanceId, roleId) {
    const { instance, definition } = await this.definition(instanceId, roleId);
    const binding = (await this.store.snapshot()).bindings.find((row) => row.key === keyOf2(instanceId, roleId)) ?? null;
    let unavailable = null;
    try {
      await this.authority.validate({ ...boundDefinition(definition, binding), agent: binding?.agent ?? definition.agent }, instance.appId);
      if (binding?.phase === "ready") await this.authority.validateExisting(binding);
    } catch (error) {
      unavailable = { code: error.code ?? "capability-unavailable", reason: error.message };
    }
    return { binding, unavailable };
  }
  serial(operation) {
    return this.gate.run(() => this.serialWithin(operation));
  }
  serialWithin(operation) {
    if (this.closing) return Promise.reject(new RoleError("unavailable", "\u89D2\u8272\u670D\u52A1\u5DF2\u5173\u95ED\u3002"));
    const task = this.pending.catch(() => {
    }).then(operation);
    this.pending = task.catch(() => {
    });
    return task;
  }
  ensure(instanceId, roleId, agent) {
    return this.serial(async () => {
      const current2 = (await this.store.snapshot()).bindings.find((row) => row.key === keyOf2(instanceId, roleId));
      if (current2 && agent && JSON.stringify([agent.source, agent.ownerAppId ?? null, agent.id]) !== JSON.stringify([current2.agent.source, current2.agent.ownerAppId ?? null, current2.agent.id])) reject2("replacement-required", "\u5DF2\u6709\u89D2\u8272\u66F4\u6362Agent\u5FC5\u987B\u660E\u786E\u66FF\u6362\u4F1A\u8BDD\u3002");
      if (current2?.phase === "intent") reject2("retry-required", "\u5DF2\u6709\u5F85\u6062\u590D\u7684\u521B\u5EFA\u8BB0\u5F55\uFF0C\u8BF7\u663E\u5F0F\u91CD\u8BD5\u3002");
      return this.finish(instanceId, roleId, agent);
    });
  }
  async expected(instanceId, roleId, sessionId, revision2) {
    await this.definition(instanceId, roleId);
    const row = (await this.store.snapshot()).bindings.find((row2) => row2.key === keyOf2(instanceId, roleId));
    if ((row?.sessionId ?? null) !== sessionId || (row?.revision ?? 0) !== revision2) reject2("binding-changed", "\u89D2\u8272\u7ED1\u5B9A\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002");
    return row;
  }
  retry(instanceId, roleId, sessionId, revision2) {
    return this.serial(async () => {
      const row = await this.expected(instanceId, roleId, sessionId, revision2);
      if (!row || row.phase !== "intent") reject2("retry-unavailable", "\u53EA\u6709\u672A\u5B8C\u6210\u7684\u521B\u5EFA\u8BB0\u5F55\u53EF\u4EE5\u91CD\u8BD5\uFF1B\u7F3A\u5931\u7684\u5386\u53F2\u4F1A\u8BDD\u8BF7\u6062\u590D\u539F\u6587\u4EF6\u6216\u660E\u786E\u66FF\u6362\u3002");
      return this.finish(instanceId, roleId);
    });
  }
  replace(instanceId, roleId, sessionId, revision2, agent) {
    return this.serial(async () => {
      const old = await this.expected(instanceId, roleId, sessionId, revision2);
      if (!old) reject2("binding-missing", "\u6CA1\u6709\u53EF\u66FF\u6362\u7684\u89D2\u8272\u7ED1\u5B9A\u3002");
      const { instance, definition } = await this.definition(instanceId, roleId);
      await this.applications.assertEnabled?.(instance.appId);
      agent ??= old.agent;
      const capability = await this.authority.validate({ ...definition, agent }, instance.appId);
      const row = { ...old, agent, presetId: capability.presetId, creation: definition.creation, sessionId: randomUUID6(), revision: old.revision + 1, phase: "intent", creationAttempt: "not-started", previousSessionIds: [...old.previousSessionIds, old.sessionId] };
      keepHistory(row, old);
      await this.store.change((data) => {
        data.bindings[data.bindings.findIndex((saved) => saved.key === row.key)] = row;
        return row;
      });
      return this.finish(instanceId, roleId);
    });
  }
  attach(instanceId, roleId, sessionId, expectedSessionId, revision2) {
    return this.serial(async () => {
      if (typeof sessionId !== "string" || !sessionId.trim()) reject2("invalid-session", "\u4F1A\u8BDD\u8EAB\u4EFD\u65E0\u6548\u3002");
      const old = await this.expected(instanceId, roleId, expectedSessionId, revision2);
      const { instance, definition } = await this.definition(instanceId, roleId);
      const owned = (await this.store.snapshot()).bindings.find((row2) => row2.key !== keyOf2(instanceId, roleId) && (row2.sessionId === sessionId || row2.previousSessionIds.includes(sessionId)));
      if (owned) reject2("session-owned", "\u539F\u751F\u4F1A\u8BDD\u5DF2\u5F52\u5C5E\u5176\u4ED6\u89D2\u8272\u6216\u5B9E\u4F8B\u3002");
      const agent = old?.agent ?? definition.agent;
      const capability = await this.authority.validate({ ...definition, agent }, instance.appId);
      await this.authority.validateAttachment({ ...definition, presetId: capability.presetId }, sessionId);
      const row = { key: keyOf2(instanceId, roleId), instanceId, roleId, appId: instance.appId, agent, presetId: capability.presetId, creation: definition.creation, sessionId, revision: (old?.revision ?? 0) + 1, phase: "ready", previousSessionIds: [.../* @__PURE__ */ new Set([...old?.previousSessionIds ?? [], ...old && old.sessionId !== sessionId ? [old.sessionId] : []])].filter((id4) => id4 !== sessionId) };
      keepHistory(row, old);
      await this.store.change((data) => {
        const index = data.bindings.findIndex((saved) => saved.key === row.key);
        if (index < 0) data.bindings.push(row);
        else data.bindings[index] = row;
        return row;
      });
      return row;
    });
  }
  resolve(instanceId, roleId, sessionId, revision2) {
    return this.serial(async () => {
      const binding = await this.expected(instanceId, roleId, sessionId, revision2);
      if (binding?.phase !== "ready") reject2("role-not-ready", "\u89D2\u8272\u4F1A\u8BDD\u5C1A\u672A\u5C31\u7EEA\uFF0C\u8BF7\u5148\u663E\u5F0F\u91CD\u8BD5\u521B\u5EFA\u3002");
      const state2 = await this.read(instanceId, roleId);
      if (!binding || state2.unavailable) reject2("role-unavailable", state2.unavailable?.reason ?? "\u89D2\u8272\u6CA1\u6709\u4F1A\u8BDD\u3002");
      return binding;
    });
  }
  open(instanceId, roleId, sessionId, revision2) {
    return this.serial(async () => {
      const row = await this.expected(instanceId, roleId, sessionId, revision2);
      if (!row) reject2("binding-missing", "\u89D2\u8272\u6CA1\u6709\u4F1A\u8BDD\u3002");
      if (row.phase !== "ready") reject2("role-not-ready", "\u89D2\u8272\u4F1A\u8BDD\u5C1A\u672A\u5C31\u7EEA\uFF0C\u8BF7\u5148\u663E\u5F0F\u91CD\u8BD5\u521B\u5EFA\u3002");
      const state2 = await this.read(instanceId, roleId);
      if (state2.unavailable) reject2("role-unavailable", state2.unavailable.reason);
      return { sessionId: row.sessionId };
    });
  }
  history(instanceId, roleId, sessionId, revision2, historicalId) {
    return this.serial(async () => {
      const row = await this.expected(instanceId, roleId, sessionId, revision2);
      if (!row?.previousSessionIds.includes(historicalId)) reject2("history-unavailable", "\u6B64\u4F1A\u8BDD\u4E0D\u5C5E\u4E8E\u89D2\u8272\u4FDD\u7559\u5386\u53F2\u3002");
      return { sessionId: historicalId };
    });
  }
  async finish(instanceId, roleId, selectedAgent) {
    const { instance, definition } = await this.definition(instanceId, roleId);
    await this.applications.assertEnabled?.(instance.appId);
    let row = (await this.store.snapshot()).bindings.find((row2) => row2.key === keyOf2(instanceId, roleId));
    const capability = await this.authority.validate({ ...boundDefinition(definition, row), agent: row?.agent ?? selectedAgent ?? definition.agent }, instance.appId);
    if (row?.presetId && row.presetId !== capability.presetId) reject2("agent-changed", "\u89D2\u8272Agent\u8EAB\u4EFD\u5DF2\u6539\u53D8\uFF0C\u8BF7\u660E\u786E\u66FF\u6362\u3002");
    if (row?.phase === "ready") {
      await this.authority.validateExisting(row);
      return row;
    }
    if (!row) {
      row = { key: keyOf2(instanceId, roleId), appId: instance.appId, instanceId, roleId, revision: 1, sessionId: randomUUID6(), presetId: capability.presetId, agent: selectedAgent ?? definition.agent, creation: definition.creation, phase: "intent", creationAttempt: "not-started", previousSessionIds: [] };
      await this.store.change((data) => {
        data.bindings.push(row);
        return row;
      });
    }
    let id4;
    if (row.creationAttempt === "not-started") {
      row = { ...row, creationAttempt: "started" };
      await this.store.change((data) => {
        data.bindings[data.bindings.findIndex((saved) => saved.key === row.key)] = row;
        return row;
      });
      await this.applications.assertInstanceReady?.(instanceId);
      id4 = await this.authority.create(row);
    } else {
      if (!this.authority.recoverCreation) reject2("creation-unknown", "\u539F\u751F\u521B\u5EFA\u7ED3\u679C\u672A\u77E5\uFF0C\u8BF7\u6838\u5BF9\u539F\u4F1A\u8BDD\u540E\u6062\u590D\u6216\u660E\u786E\u66FF\u6362\u3002");
      id4 = await this.authority.recoverCreation(row);
    }
    if (id4 !== row.sessionId) reject2("native-identity", "\u539F\u751F\u4F1A\u8BDD\u8EAB\u4EFD\u4E0D\u5339\u914D\u3002");
    const ready = { ...row, phase: "ready", revision: row.revision + 1 };
    await this.store.change((data) => {
      data.bindings[data.bindings.findIndex((saved) => saved.key === row.key)] = ready;
      return ready;
    });
    return ready;
  }
  dispose() {
    if (!this.disposePromise) {
      this.closing = true;
      this.adoptions.close();
      this.disposePromise = this.gate.run(async () => {
        await this.pending;
        await this.store.close();
      });
    }
    return this.disposePromise;
  }
};

// src/framework/application-task-owners.mjs
var fail5 = (code, message) => {
  throw new RoleError(code, message);
};
var identifier = (value) => typeof value === "string" && /^[a-z][a-z0-9.-]{0,79}$/.test(value);
var key = (appId, kind) => JSON.stringify([appId, kind]);
var ApplicationTaskOwners = class {
  constructor(directory) {
    this.directory = directory;
    this.entries = /* @__PURE__ */ new Map();
  }
  contribute(appId, kind, owner) {
    if (this.directory.closing || !identifier(appId) || !identifier(kind) || typeof owner?.version !== "string" || !owner.version || owner.version.length > 80 || !["prepare", "validate", "beforeSubmit", "accepted"].every((name2) => typeof owner[name2] === "function") || this.entries.has(key(appId, kind))) fail5("task-owner-invalid", "\u5E94\u7528\u4EFB\u52A1\u6240\u6709\u8005\u65E0\u6548\u6216\u91CD\u590D\u3002");
    const entry = { appId, kind, owner, version: owner.version, active: true, pending: /* @__PURE__ */ new Set() };
    this.entries.set(key(appId, kind), entry);
    return async () => {
      entry.active = false;
      if (this.entries.get(key(appId, kind)) === entry) this.entries.delete(key(appId, kind));
      await Promise.allSettled([...entry.pending]);
    };
  }
  entry(appId, kind, version) {
    const entry = this.entries.get(key(appId, kind));
    if (!entry?.active || version !== void 0 && entry.version !== version) fail5("task-owner-unavailable", "\u5E94\u7528\u4EFB\u52A1\u6240\u6709\u8005\u6682\u4E0D\u53EF\u7528\u6216\u7248\u672C\u5DF2\u53D8\u5316\uFF1B\u4E0D\u4F1A\u6539\u7528\u5176\u4ED6\u53D1\u9001\u901A\u9053\u3002");
    return entry;
  }
  assert(entry) {
    if (this.entry(entry.appId, entry.kind) !== entry) fail5("task-owner-unavailable", "\u5E94\u7528\u4EFB\u52A1\u6240\u6709\u8005\u5DF2\u66F4\u6362\uFF0C\u8BF7\u91CD\u65B0\u51C6\u5907\u3002");
  }
  invoke(entry, method, ...args) {
    this.assert(entry);
    const task = Promise.resolve().then(() => entry.owner[method](...args.map((value) => structuredClone(value))));
    entry.pending.add(task);
    void task.finally(() => entry.pending.delete(task)).catch(() => {
    });
    return task.then((value) => {
      this.assert(entry);
      return value;
    });
  }
  async plan(input) {
    if (!identifier(input.kind) || JSON.stringify(input.payload ?? null).length > 32768) fail5("task-owner-input-invalid", "\u5E94\u7528\u4EFB\u52A1\u7C7B\u578B\u6216\u6765\u6E90\u9009\u62E9\u65E0\u6548\u3002");
    const context = await this.directory.applications.resolveView(input.viewId);
    if (context.application.kind !== "deep") fail5("deep-required", "\u666E\u901A\u7F51\u9875\u6CA1\u6709\u5E94\u7528\u4EFB\u52A1\u6743\u9650\u3002");
    const entry = this.entry(context.instance.appId, input.kind);
    const plan = await this.invoke(entry, "prepare", { appId: context.instance.appId, instanceId: context.instance.id, viewId: context.view.id, roleId: input.roleId }, input.payload ?? null);
    if (typeof plan?.id !== "string" || !plan.id || plan.id.length > 256 || typeof plan.text !== "string" || !Array.isArray(plan.contexts ?? []) || JSON.stringify(plan.token ?? null).length > 32768) fail5("task-owner-plan-invalid", "\u5E94\u7528\u672A\u63D0\u4F9B\u53EF\u9A8C\u8BC1\u7684\u4EFB\u52A1\u6765\u6E90\u3002");
    return { input: { viewId: input.viewId, roleId: input.roleId, text: plan.text, contexts: plan.contexts ?? [] }, preparation: { kind: entry.kind, id: plan.id, ownerAppId: entry.appId, ownerVersion: entry.version, token: structuredClone(plan.token ?? null) } };
  }
  forTask(row) {
    const p = row.preparation;
    if (!p?.ownerAppId || p.ownerAppId !== row.appId) fail5("task-owner-invalid", "\u4EFB\u52A1\u6765\u6E90\u4E0E\u5E94\u7528\u4E0D\u5339\u914D\u3002");
    return this.entry(row.appId, p.kind, p.ownerVersion);
  }
  validate(row) {
    return this.invoke(this.forTask(row), "validate", row);
  }
  beforeSubmit(row) {
    return this.invoke(this.forTask(row), "beforeSubmit", row);
  }
  async reject(row) {
    const entry = this.forTask(row);
    if (typeof entry.owner.notAdmitted !== "function") fail5("task-owner-recovery-unavailable", "Owner cannot recover proven no-admission; restore the compatible owner.");
    await this.invoke(entry, "notAdmitted", row);
    return this.directory.put({ ...row, ownerRejection: "done", notice: "\u672A\u8C03\u7528\u539F\u751F\u53D1\u9001\uFF1B\u5E94\u7528\u53D1\u9001\u6807\u8BB0\u5DF2\u6062\u590D\uFF0C\u53EF\u91CD\u65B0\u51C6\u5907\u3002" });
  }
  async finalize(row) {
    try {
      await this.invoke(this.forTask(row), "accepted", row);
      return await this.directory.put({ ...row, ownerFinalization: "done", notice: "\u5DF2\u8FDB\u5165\u539F\u751F\u4F1A\u8BDD\uFF1B\u5E94\u7528\u53D1\u9001\u6807\u8BB0\u5DF2\u786E\u8BA4\u3002" });
    } catch {
      return this.directory.put({ ...row, ownerFinalization: "pending", notice: "\u539F\u751F\u5DF2\u63A5\u7EB3\uFF1B\u5E94\u7528\u53D1\u9001\u6807\u8BB0\u5F85\u6062\u590D\u3002\u4E0D\u4F1A\u518D\u6B21\u53D1\u9001\u539F\u751F\u6D88\u606F\u3002" });
    }
  }
  async stop(row) {
    try {
      const entry = this.forTask(row);
      if (typeof entry.owner.stop === "function") await this.invoke(entry, "stop", row);
    } catch {
    }
  }
  async close() {
    const entries = [...this.entries.values()];
    for (const entry of entries) entry.active = false;
    this.entries.clear();
    await Promise.allSettled(entries.flatMap((entry) => [...entry.pending]));
  }
};

// src/framework/tasks.mjs
var TaskStore = class extends RoleStore {
  constructor(file) {
    super(file, [1, 2, 4]);
  }
};
var fail6 = (code, message) => {
  throw new RoleError(code, message);
};
var textOf = (value) => {
  if (typeof value !== "string" || !value.trim() || value.length > 24e3) fail6("task-text-invalid", "\u8BF7\u8F93\u5165\u4EFB\u52A1\uFF0C\u6700\u591A24000\u5B57\u3002");
  return value;
};
var TaskDirectory = class {
  constructor(store, { applications, roles, resources, gate = new AdmissionGate(), native }) {
    Object.assign(this, { store, applications, roles, resources, gate, native });
    this.operations = /* @__PURE__ */ new Set();
    this.closing = false;
    this.preparationOwners = /* @__PURE__ */ new Map();
    this.applicationOwners = new ApplicationTaskOwners(this);
  }
  run(operation, serial = true) {
    if (this.closing) return Promise.reject(new RoleError("unavailable", "\u4EFB\u52A1\u72B6\u6001\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002"));
    const task = serial ? this.gate.run(() => {
      if (this.closing) fail6("unavailable", "\u4EFB\u52A1\u72B6\u6001\u6240\u6709\u8005\u5DF2\u5173\u95ED\u3002");
      return operation();
    }) : Promise.resolve().then(operation);
    this.operations.add(task);
    void task.finally(() => this.operations.delete(task)).catch(() => {
    });
    return task;
  }
  close() {
    if (!this.closePromise) {
      this.closing = true;
      this.closePromise = (async () => {
        await Promise.allSettled([...this.operations]);
        await this.applicationOwners.close();
        await this.store.close();
      })();
    }
    return this.closePromise;
  }
  list(viewId) {
    return this.run(async () => {
      const context = await (this.applications.resolveStoredView?.(viewId) ?? this.applications.resolveView(viewId));
      return (await this.store.snapshot()).tasks?.filter((row) => row.instanceId === context.instance.id).map((row) => this.present(row)) ?? [];
    }, false);
  }
  present(row) {
    const value = structuredClone(row);
    if (value.status === "submitting") {
      value.status = "unknown";
      value.notice = "\u63D0\u4EA4\u7ED3\u679C\u5C1A\u672A\u786E\u8BA4\u3002\u8BF7\u67E5\u770B\u539F\u751F\u4F1A\u8BDD\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\u3002";
    }
    return value;
  }
  handoff() {
    return this.run(async () => ({ tasks: (await this.store.snapshot()).tasks?.map((row) => this.present(row)) ?? [], roles: await this.roles.handoff?.() ?? [] }), false);
  }
  async knownSession(id4) {
    const task = (await this.store.snapshot()).tasks?.find((row) => row.requestId && row.sessionId === id4);
    const roles = await this.roles.handoff?.() ?? [];
    if (!task && !roles.some((row) => row.sessionId === id4 || row.previousSessionIds.includes(id4))) fail6("session-not-owned", "\u4F1A\u8BDD\u4E0D\u5728\u6301\u4E45\u4EFB\u52A1\u6216\u89D2\u8272\u4EA4\u63A5\u8BB0\u5F55\u4E2D\u3002");
    const owned = task ?? roles.find((row) => row.sessionId === id4 || row.previousSessionIds.includes(id4));
    if (owned?.instanceId) await this.applications.assertInstanceReady?.(owned.instanceId);
    return { sessionId: id4 };
  }
  openSession(id4) {
    return this.run(() => this.knownSession(id4), false);
  }
  stopSession(id4) {
    return this.run(async () => {
      const value = await this.knownSession(id4);
      for (const row of (await this.store.snapshot()).tasks ?? []) if (row.sessionId === id4) {
        await this.stopPreparation(row);
        if (row.preparation) await this.put({ ...row, stopRequestedAt: Date.now() });
      }
      await this.native.cancel(value);
      return { ...value, notice: "\u5DF2\u8BF7\u6C42\u539F\u751FStop\uFF1B\u4FDD\u7559\u6392\u961F\u6D88\u606F\uFF0C\u5DF2\u53D1\u751F\u7684\u5199\u5165\u4E0D\u4F1A\u56DE\u6EDA\u3002" };
    }, false);
  }
  async find(id4) {
    const row = (await this.store.snapshot()).tasks?.find((row2) => row2.id === id4);
    if (!row) fail6("task-missing", "\u4EFB\u52A1\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    return row;
  }
  registerPreparationOwner(kind, owner) {
    if (!/^[a-z][a-z0-9.-]*$/.test(kind) || this.preparationOwners.has(kind) || typeof owner?.validate !== "function" || typeof owner?.stop !== "function") fail6("preparation-owner-invalid", "\u4EFB\u52A1\u51C6\u5907\u6240\u6709\u8005\u65E0\u6548\u6216\u91CD\u590D\u3002");
    this.preparationOwners.set(kind, owner);
    return () => {
      if (this.preparationOwners.get(kind) === owner) this.preparationOwners.delete(kind);
    };
  }
  contributeOwner(appId, kind, owner) {
    return this.applicationOwners.contribute(appId, kind, owner);
  }
  prepareOwned(input) {
    return this.run(async () => {
      const plan = await this.applicationOwners.plan(input);
      return this.prepare(plan.input, plan.preparation);
    });
  }
  recoverOwner(id4) {
    return this.run(async () => {
      const row = await this.find(id4);
      if (!row.requestId || !row.preparation?.ownerAppId) fail6("task-owner-recovery-invalid", "No application admission receipt.");
      if (row.status === "failed" && row.ownerRejection) return row.ownerRejection === "done" ? row : this.applicationOwners.reject(row);
      if (row.status !== "accepted") fail6("task-owner-recovery-invalid", "Native admission remains uncertain.");
      return row.ownerFinalization === "done" ? row : this.applicationOwners.finalize(row);
    });
  }
  async notAdmitted(row, error) {
    return this.put({ ...row, status: "failed", ownerRejection: "pending", notice: "\u672A\u8C03\u7528\u539F\u751F\u53D1\u9001\uFF1B\u8BF7\u660E\u786E\u6062\u590D\u5E94\u7528\u53D1\u9001\u6807\u8BB0\u540E\u91CD\u65B0\u51C6\u5907\u3002", error: String(error.message ?? error).slice(0, 1e3) });
  }
  async validatePreparation(row) {
    if (!row.preparation) return;
    if (row.preparation.ownerAppId) return this.applicationOwners.validate(row);
    const owner = this.preparationOwners.get(row.preparation.kind);
    if (!owner) fail6("preparation-owner-unavailable", "\u6B64\u53D7\u7BA1\u4EFB\u52A1\u7684\u51C6\u5907\u6240\u6709\u8005\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u6062\u590D\u670D\u52A1\uFF1B\u4E0D\u4F1A\u6539\u7528\u5176\u4ED6\u901A\u9053\u3002");
    await owner.validate(row);
  }
  async stopPreparation(row) {
    if (row.preparation?.ownerAppId) return this.applicationOwners.stop(row);
    if (row.preparation) await this.preparationOwners.get(row.preparation.kind)?.stop(row);
  }
  prepareFromWeb(input, source) {
    if (source?.kind !== "website-module" || typeof source.moduleId !== "string" || !/^[a-z][a-z0-9.-]{0,79}$/.test(source.moduleId) || typeof source.capabilityId !== "string" || source.capabilityId.length < 1 || source.capabilityId.length > 200 || !Number.isSafeInteger(source.revision) || source.revision < 1 || Object.keys(source).some((key2) => !["kind", "origin", "moduleId", "capabilityId", "revision"].includes(key2))) fail6("web-source-invalid", "\u7F51\u9875\u6765\u6E90\u65E0\u6548\u3002");
    let url;
    try {
      url = new URL(source.origin);
    } catch {
      fail6("web-source-invalid", "\u7F51\u9875\u6765\u6E90\u65E0\u6548\u3002");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.origin !== source.origin) fail6("web-source-invalid", "\u7F51\u9875\u6765\u6E90\u9700\u8981\u7CBE\u786Eorigin\u3002");
    return this.prepare(input, void 0, source);
  }
  prepare(input, preparation, webSource) {
    return this.run(async () => {
      const { view, instance, application } = await this.applications.resolveView(input.viewId);
      await this.applications.assertInstanceReady?.(instance.id);
      if (application.kind !== "deep") fail6("deep-required", "\u7F51\u9875\u6CA1\u6709\u4EFB\u52A1\u6267\u884C\u6743\u9650\u3002");
      await this.applications.assertEnabled?.(instance.appId);
      const role = await this.roles.read(instance.id, input.roleId);
      if (role.unavailable) fail6("role-unavailable", role.unavailable.reason);
      const binding = role.binding;
      if (binding?.phase !== "ready") fail6("role-not-ready", "\u8BF7\u5148\u5728\u5E94\u7528\u89D2\u8272\u4E2D\u521B\u5EFA\u53EF\u7528\u4F1A\u8BDD\u3002");
      if (preparation?.ownerAppId) {
        if (preparation.ownerAppId !== instance.appId) fail6("task-owner-invalid", "\u5E94\u7528\u4EFB\u52A1\u6765\u6E90\u4E0D\u5339\u914D\u3002");
        this.applicationOwners.entry(instance.appId, preparation.kind, preparation.ownerVersion);
      } else if (preparation && (!this.preparationOwners.has(preparation.kind) || typeof preparation.id !== "string")) fail6("preparation-owner-unavailable", "\u4EFB\u52A1\u51C6\u5907\u6240\u6709\u8005\u6682\u4E0D\u53EF\u7528\u3002");
      const contexts = await this.resources.captureTaskContexts(input.viewId, input.contexts ?? []);
      const row = { id: randomUUID7(), revision: 1, status: "prepared", appId: instance.appId, instanceId: instance.id, instanceRevision: instance.revision, roleId: input.roleId, sessionId: binding.sessionId, bindingRevision: binding.revision, source: { viewId: view.id, viewType: view.type, applicationTitle: application.title, ...webSource ? { web: structuredClone(webSource) } : {} }, ...preparation ? { preparation: structuredClone(preparation) } : {}, text: textOf(input.text), contexts, createdAt: Date.now() };
      await this.store.change((data) => {
        data.tasks ??= [];
        if (preparation) data.schema = Math.max(data.schema, preparation.ownerAppId ? 4 : 2);
        data.tasks.push(row);
        return row;
      });
      return row;
    });
  }
  edit(id4, revision2, input) {
    return this.run(async () => {
      const row = await this.find(id4);
      if (row.status !== "prepared" || row.revision !== revision2) fail6("task-changed", "\u4EFB\u52A1\u5DF2\u66F4\u65B0\u6216\u53D1\u9001\uFF0C\u8BF7\u5237\u65B0\u3002");
      const text6 = textOf(input.text);
      if (!Array.isArray(input.contexts) || input.contexts.reduce((sum, c) => sum + (typeof c?.text === "string" ? c.text.length : 32001), 0) > 32e3 || input.contexts.some((c) => !row.contexts.some((old) => old.id === c.id) || typeof c.text !== "string" || c.text.length > 16e3) || new Set(input.contexts.map((c) => c.id)).size !== input.contexts.length) fail6("context-invalid", "\u53EA\u80FD\u7F16\u8F91\u6216\u79FB\u9664\u5DF2\u51C6\u5907\u7684\u4E0A\u4E0B\u6587\u3002");
      const next = { ...row, text: text6, contexts: input.contexts.map((c) => ({ ...row.contexts.find((old) => old.id === c.id), text: c.text })), revision: row.revision + 1 };
      await this.put(next);
      return next;
    });
  }
  discard(id4, revision2) {
    return this.run(async () => {
      const row = await this.find(id4);
      if (row.status !== "prepared" || row.revision !== revision2) fail6("task-changed", "\u4EFB\u52A1\u5DF2\u66F4\u65B0\u6216\u53D1\u9001\u3002");
      await this.stopPreparation(row);
      return this.put({ ...row, status: "discarded", revision: row.revision + 1 });
    });
  }
  put(row) {
    return this.store.change((data) => {
      const index = data.tasks.findIndex((saved) => saved.id === row.id), stopRequestedAt = Math.max(data.tasks[index].stopRequestedAt ?? 0, row.stopRequestedAt ?? 0);
      const next = { ...row, ...stopRequestedAt ? { stopRequestedAt } : {} };
      data.tasks[index] = next;
      return next;
    });
  }
  async validate(row) {
    await this.applications.assertInstanceReady?.(row.instanceId);
    await this.validatePreparation(row);
    await this.applications.assertEnabled?.(row.appId);
    const context = await this.applications.resolveView(row.source.viewId);
    if (context.instance.id !== row.instanceId || context.instance.appId !== row.appId || context.instance.revision !== row.instanceRevision) fail6("source-changed", "\u6765\u6E90\u5B9E\u4F8B\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u51C6\u5907\u3002");
    await this.roles.resolve(row.instanceId, row.roleId, row.sessionId, row.bindingRevision);
    const current2 = await this.resources.captureTaskContexts(row.source.viewId, row.contexts.map((c) => c.reference));
    if (current2.length !== row.contexts.length || current2.some((c, index) => c.fingerprint !== row.contexts[index].fingerprint)) fail6("context-changed", "\u8D44\u6599\u6216\u5171\u4EAB\u6388\u6743\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u51C6\u5907\u4EFB\u52A1\u3002");
  }
  submit(id4, revision2) {
    return this.run(async () => {
      const prepared = await this.find(id4);
      if (prepared.requestId) return this.present(prepared);
      if (prepared.preparation?.ownerAppId) return this.submitOwned(prepared, revision2);
      return this.resources.withTaskLease(prepared.source.viewId, prepared.contexts.map((c) => c.reference), async () => {
        let row = await this.find(id4);
        if (row.requestId) return this.present(row);
        if (row.status !== "prepared" || row.revision !== revision2) fail6("task-changed", "\u4EFB\u52A1\u5DF2\u66F4\u65B0\u6216\u653E\u5F03\uFF0C\u8BF7\u5237\u65B0\u3002");
        await this.validate(row);
        const prompt = [row.text, ...row.contexts.map((c) => "\u8D44\u6599\u4E0A\u4E0B\u6587\uFF08\u7528\u6237\u786E\u8BA4\uFF0C\u975E\u989D\u5916\u6743\u9650\uFF09\uFF1A" + c.title + "\n" + c.text)].join("\n\n");
        row = { ...row, revision: row.revision + 1, status: "submitting", requestId: randomUUID7(), submittedAt: Date.now(), payload: { sessionId: row.sessionId, mode: "queue", content: [{ type: "text", text: prompt }] } };
        await this.put(row);
        try {
          await this.validate(row);
        } catch (error) {
          return this.put({ ...row, status: "failed", notice: error.message });
        }
        try {
          const result = await this.gate.detached(() => this.native.prompt({ ...row.payload, requestId: row.requestId }, AbortSignal.timeout(15e3)));
          if (result?.accepted !== true) throw Error("\u539F\u751F\u672A\u8FD4\u56DE\u51C6\u5165\u56DE\u6267\u3002");
          await this.native.flush?.();
          row = { ...row, status: "accepted", notice: "\u5DF2\u8FDB\u5165\u539F\u751F\u4F1A\u8BDD\u3002\u6267\u884C\u7ED3\u679C\u3001\u95EE\u9898\u3001\u5BA1\u6279\u548C\u8F68\u8FF9\u8BF7\u5728\u539F\u751F\u5BF9\u8BDD\u67E5\u770B\u3002" };
          return await this.put(row);
        } catch (error) {
          const unknown = { ...row, status: "unknown", notice: "\u63D0\u4EA4\u7ED3\u679C\u672A\u77E5\uFF0C\u8BF7\u67E5\u770B\u539F\u751F\u4F1A\u8BDD\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\u3002", error: String(error.message ?? error).slice(0, 1e3) };
          try {
            await this.put(unknown);
          } catch {
          }
          return unknown;
        }
      });
    });
  }
  async submitOwned(row, revision2) {
    if (row.status !== "prepared" || row.revision !== revision2) fail6("task-changed", "\u4EFB\u52A1\u5DF2\u66F4\u65B0\u6216\u653E\u5F03\uFF0C\u8BF7\u5237\u65B0\u3002");
    await this.validate(row);
    const prompt = [row.text, ...row.contexts.map((c) => "\u8D44\u6599\u4E0A\u4E0B\u6587\uFF08\u7528\u6237\u786E\u8BA4\uFF0C\u975E\u989D\u5916\u6743\u9650\uFF09\uFF1A" + c.title + "\n" + c.text)].join("\n\n");
    row = { ...row, revision: row.revision + 1, status: "submitting", requestId: randomUUID7(), submittedAt: Date.now(), payload: { sessionId: row.sessionId, mode: "queue", content: [{ type: "text", text: prompt }] } };
    await this.put(row);
    try {
      await this.applicationOwners.beforeSubmit(row);
    } catch (error) {
      return this.notAdmitted(row, error);
    }
    let nativeAttempted = false;
    try {
      row = await this.resources.withTaskLease(row.source.viewId, row.contexts.map((c) => c.reference), async () => {
        try {
          await this.validate(row);
        } catch (error) {
          return this.notAdmitted(row, error);
        }
        try {
          nativeAttempted = true;
          const result = await this.gate.detached(() => this.native.prompt({ ...row.payload, requestId: row.requestId }, AbortSignal.timeout(15e3)));
          if (result?.accepted !== true) throw Error("\u539F\u751F\u672A\u8FD4\u56DE\u51C6\u5165\u56DE\u6267\u3002");
          await this.native.flush?.();
          return this.put({ ...row, status: "accepted", ownerFinalization: "pending", notice: "\u5DF2\u8FDB\u5165\u539F\u751F\u4F1A\u8BDD\uFF1B\u5E94\u7528\u53D1\u9001\u6807\u8BB0\u6B63\u5728\u786E\u8BA4\u3002" });
        } catch (error) {
          const unknown = { ...row, status: "unknown", notice: "\u63D0\u4EA4\u7ED3\u679C\u672A\u77E5\uFF0C\u8BF7\u67E5\u770B\u539F\u751F\u4F1A\u8BDD\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\u3002", error: String(error.message ?? error).slice(0, 1e3) };
          try {
            await this.put(unknown);
          } catch {
          }
          return unknown;
        }
      });
    } catch (error) {
      if (nativeAttempted) throw error;
      return this.notAdmitted(row, error);
    }
    return row.status === "accepted" ? this.applicationOwners.finalize(row) : row;
  }
  open(id4) {
    return this.run(async () => {
      const row = await this.find(id4);
      await this.applications.assertInstanceReady?.(row.instanceId);
      if (!row.requestId) fail6("not-submitted", "\u6B64\u51C6\u5907\u4EFB\u52A1\u5C1A\u672A\u53D1\u9001\u3002");
      return { sessionId: row.sessionId };
    }, false);
  }
  stop(id4) {
    return this.run(async () => {
      const row = await this.find(id4);
      if (!row.requestId || !["accepted", "unknown", "submitting"].includes(row.status)) fail6("not-submitted", "\u6B64\u4EFB\u52A1\u6CA1\u6709\u51C6\u5165\u8BB0\u5F55\u3002");
      await this.stopPreparation(row);
      if (row.preparation) await this.put({ ...row, stopRequestedAt: Date.now() });
      await this.native.cancel({ sessionId: row.sessionId });
      await this.put({ ...row, stopRequestedAt: Date.now() });
      return { sessionId: row.sessionId, notice: "\u5DF2\u8BF7\u6C42\u539F\u751FStop\uFF1B\u961F\u5217\u4FDD\u7559\uFF0C\u5DF2\u53D1\u751F\u7684\u5199\u5165\u4E0D\u4F1A\u56DE\u6EDA\u3002" };
    }, false);
  }
};

// src/framework/task-host.mjs
var actionFields = {
  prepare: ["action", "viewId", "roleId", "text", "contexts"],
  "prepare-owned": ["action", "viewId", "roleId", "kind", "payload"],
  list: ["action", "viewId"],
  edit: ["action", "viewId", "id", "revision", "text", "contexts"],
  discard: ["action", "viewId", "id", "revision"],
  submit: ["action", "viewId", "id", "revision"],
  open: ["action", "viewId", "id", "revision"],
  stop: ["action", "viewId", "id", "revision"],
  "recover-owner": ["action", "viewId", "id", "revision"],
  handoff: ["action"],
  "handoff-open": ["action", "id"],
  "handoff-stop": ["action", "id"]
};
function mountTasks(ctx2) {
  let owner = null, closing = false;
  ctx2.inject(["worktableAdmission", "worktableApplications", "worktableRoles", "worktableResources", "profileContext", "connection", "connection.authentication", "sessionController", "sessionPersistence"], (child) => {
    child.effect(async function* () {
      const store = await TaskStore.open(join4(child.profileContext.dir, "worktable-platform", "tasks.v1.json"));
      const tasks = new TaskDirectory(store, { gate: child.worktableAdmission, applications: child.worktableApplications, roles: child.worktableRoles, resources: child.worktableResources, native: { prompt: (request, signal) => child.sessionController.prompt(request, signal), flush: () => child.sessionPersistence.flush(), cancel: (request) => child.sessionController.cancel(request) } });
      const lifetime = new RequestLifetime();
      const runtime = { tasks, connection: child.connection, requests: lifetime.requests, lifetime };
      owner = runtime;
      try {
        child.provide("worktableTasks", tasks);
        child.provide("worktableTaskOwners", Object.freeze({ contribute: (appId, kind, handler) => tasks.contributeOwner(appId, kind, handler) }));
      } catch (error) {
        if (owner === runtime) owner = null;
        try {
          await lifetime.close(() => tasks.close());
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "\u4EFB\u52A1\u542F\u52A8\u5931\u8D25\uFF1B\u6E05\u7406\u4E5F\u6709\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u5168\u90E8\u8BCA\u65AD\u3002");
        }
        throw error;
      }
      yield async () => {
        if (owner === runtime) owner = null;
        await lifetime.close(() => tasks.close());
      };
    }, "worktable durable task owner");
  });
  const remove = ctx2.webServer.register({ kind: "exact", path: "/api/worktable/tasks", handler: async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const runtime = owner;
    if (!runtime || closing) return send(503, { code: "task-unavailable", error: "\u4EFB\u52A1\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF1B\u51C6\u5907\u8BB0\u5F55\u4FDD\u7559\uFF0C\u539F\u751F\u4F1A\u8BDD\u4ECD\u53EF\u64CD\u4F5C\u3002" });
    const admitted = runtime.connection.admit(req);
    if ("rejection" in admitted) return send(admitted.rejection, { error: "\u8BF7\u767B\u5F55\u5F53\u524DDSH\u3002" });
    const request = (async () => {
      try {
        if (req.method !== "POST") return send(405, { error: "POST required" });
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, { error: "JSON required" });
        const text6 = await readRequestText(req, 18e4, () => new RoleError("request-too-large", "\u4EFB\u52A1\u8BF7\u6C42\u8FC7\u5927\u3002"), runtime.lifetime.controller.signal);
        let body;
        try {
          body = JSON.parse(text6);
        } catch {
          throw new RoleError("invalid-request", "JSON\u683C\u5F0F\u65E0\u6548\u3002");
        }
        ;
        if (!body || Array.isArray(body) || typeof body !== "object") throw new RoleError("invalid-request", "\u4EFB\u52A1\u8BF7\u6C42\u683C\u5F0F\u65E0\u6548\u3002");
        if (typeof body.action !== "string" || !Object.hasOwn(actionFields, body.action)) throw new RoleError("invalid-action", "\u4E0D\u652F\u6301\u6B64\u4EFB\u52A1\u64CD\u4F5C\u3002");
        if (Object.keys(body).some((key2) => !actionFields[body.action].includes(key2))) throw new RoleError("invalid-request", "\u4E0D\u80FD\u5728\u4EFB\u52A1\u8BF7\u6C42\u4E2D\u6307\u5B9A\u4EFB\u610F\u5B9E\u4F8B\u3001\u4F1A\u8BDD\u6216\u53D1\u9001\u901A\u9053\u3002");
        runtime.lifetime.check();
        const { tasks } = runtime;
        if (body.action === "handoff") return send(200, await tasks.handoff());
        if (body.action === "handoff-open") return send(200, await tasks.openSession(body.id));
        if (body.action === "handoff-stop") return send(200, await tasks.stopSession(body.id));
        const historical = ["list", "open", "stop"].includes(body.action), context = await (historical && tasks.applications.resolveStoredView ? tasks.applications.resolveStoredView(body.viewId) : tasks.applications.resolveView(body.viewId));
        if (!historical && context.application.kind !== "deep") throw new RoleError("deep-required", "\u7F51\u9875\u6CA1\u6709\u4EFB\u52A1\u6267\u884C\u6743\u9650\u3002");
        if (!["prepare", "prepare-owned", "list"].includes(body.action)) {
          const row = await tasks.find(body.id);
          if (row.instanceId !== context.instance.id) throw new RoleError("task-owner", "\u4EFB\u52A1\u4E0D\u5C5E\u4E8E\u5F53\u524D\u5E94\u7528\u5B9E\u4F8B\u3002");
        }
        let value;
        switch (body.action) {
          case "list":
            value = await tasks.list(body.viewId);
            break;
          case "prepare":
            value = await tasks.prepare(body);
            break;
          case "prepare-owned":
            value = await tasks.prepareOwned(body);
            break;
          case "recover-owner":
            value = await tasks.recoverOwner(body.id);
            break;
          case "edit":
            value = await tasks.edit(body.id, body.revision, body);
            break;
          case "discard":
            value = await tasks.discard(body.id, body.revision);
            break;
          case "submit":
            value = await tasks.submit(body.id, body.revision);
            break;
          case "open":
            value = await tasks.open(body.id);
            break;
          case "stop":
            value = await tasks.stop(body.id);
            break;
          default:
            throw new RoleError("invalid-action", "\u4E0D\u652F\u6301\u6B64\u4EFB\u52A1\u64CD\u4F5C\u3002");
        }
        return send(200, value);
      } catch (error) {
        return send(error.status ?? 500, { code: error.code ?? "task-failed", error: error.message ?? "\u4EFB\u52A1\u64CD\u4F5C\u5931\u8D25\uFF1B\u8BB0\u5F55\u4FDD\u7559\u3002" });
      }
    })();
    runtime.requests.add(request);
    try {
      await request;
    } finally {
      runtime.requests.delete(request);
    }
  } });
  ctx2.effect(() => () => {
    closing = true;
    remove();
  }, "worktable authenticated task route");
}

// src/framework/generation-host.mjs
import { join as join6 } from "node:path";

// src/framework/generations.mjs
import { randomUUID as randomUUID8, createHash as createHash3 } from "node:crypto";
import { realpath as realpath2, mkdir as mkdir2, open as open2 } from "node:fs/promises";
import { join as join5, relative, isAbsolute as isAbsolute5, extname } from "node:path";
var GenerationError = class extends Error {
  constructor(code, message, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
};
var fail7 = (code, message) => {
  throw new GenerationError(code, message);
};
var hash2 = (value) => createHash3("sha256").update(JSON.stringify(value)).digest("hex");
var targetIdentity = (value) => {
  const { recipeRevision, ...identity2 } = value;
  return identity2;
};
var generatedStructure = (recipe, pageId, moduleId) => {
  const module = recipe.pages.find((page) => page.id === pageId)?.modules.find((module2) => module2.id === moduleId);
  return hash2({ module, role: recipe.roles.find((role) => role.id === module?.roleId) });
};
function validate(data) {
  if (data.schema !== 1 || !Array.isArray(data.generations)) throw Error("Invalid generation ledger");
  const ids = /* @__PURE__ */ new Set();
  for (const row of data.generations) {
    if (typeof row.id !== "string" || ids.has(row.id) || !row.target?.viewId || !row.target.instanceId || typeof row.root !== "string" || !["preparing", "prepared", "preview", "applying", "applied", "revoked"].includes(row.status)) throw Error("Invalid generation");
    ids.add(row.id);
  }
}
var GenerationDirectory = class {
  constructor(file, { applications, compositions, tasks, roles, gate = applications.gate, inspectNative }) {
    Object.assign(this, { applications, compositions, tasks, roles, gate, inspectNative });
    this.store = new ProfileFileStore(file, () => ({ schema: 1, generations: [] }), validate);
    this.pending = Promise.resolve();
    this.closed = false;
    this.revoked = /* @__PURE__ */ new Set();
    this.remove = tasks.registerPreparationOwner("module-generation", { validate: (row) => this.validateTask(row), stop: (row) => this.revoke(row.preparation.id, "\u5DF2\u8BF7\u6C42\u539F\u751F\u505C\u6B62\uFF0C\u65E7\u7ED3\u679C\u4E0D\u80FD\u5E94\u7528\u3002") });
    this.removeGenerationOwner = compositions.registerGenerationOwner({ validate: (binding, recipe) => this.validateBinding(binding, recipe), assert: (binding) => {
      if (this.revoked.has(binding.draft.generationId)) fail7("generation-revoked", "Stop\u6216\u64A4\u9500\u5DF2\u5148\u4E8E\u542F\u7528\u4E8B\u52A1\u63D0\u4EA4\u751F\u6548\u3002");
    } });
  }
  change(operation) {
    const job = this.pending.then(async () => {
      if (this.closed) fail7("generation-unavailable", "\u751F\u6210\u670D\u52A1\u5DF2\u5173\u95ED\u3002");
      const data = await this.store.read(), value = await operation(data);
      await this.store.write(data);
      return structuredClone(value);
    });
    this.pending = job.catch(() => {
    });
    return job;
  }
  async list(viewId) {
    const context = await this.applications.resolveStoredView(viewId);
    await this.pending;
    return (await this.store.read()).generations.filter((row) => row.target.instanceId === context.instance.id);
  }
  async find(id4) {
    await this.pending;
    const row = (await this.store.read()).generations.find((row2) => row2.id === id4);
    if (!row) fail7("generation-missing", "\u751F\u6210\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
    return row;
  }
  async target(viewId, pageId, moduleId) {
    const context = await this.applications.resolveView(viewId);
    await this.applications.assertEnabled(context.instance.appId);
    const row = await this.compositions.get(context.instance.appId), page = row.draft.pages.find((row2) => row2.id === pageId), module = page?.modules.find((row2) => row2.id === moduleId), viewPage = context.view.type === "page" ? row.running?.pages[0]?.id : context.view.type.slice(5);
    if (!row.running || viewPage !== pageId || !module || module.type !== "custom" || !module.roleId) fail7("generation-target-invalid", "\u8BF7\u5728\u5F53\u524D\u9875\u9762\u4FDD\u5B58\u5E76\u542F\u7528\u4E00\u4E2A\u7ED1\u5B9A\u89D2\u8272\u7684\u81EA\u5B9A\u4E49\u6A21\u5757\u3002");
    return { context, row, module, value: { projectId: context.instance.projectId, appId: context.instance.appId, instanceId: context.instance.id, instanceRevision: context.instance.revision, viewId, pageId, moduleId, recipeVersion: row.draft.version, recipeRevision: row.revision, runningVersion: row.running.version, recipeFingerprint: hash2({ draft: row.draft, running: row.running }), moduleFingerprint: hash2(module) } };
  }
  async current(row) {
    if (this.revoked.has(row.id) || row.status === "revoked" || row.status === "applied" || row.status === "applying") fail7("generation-revoked", "\u751F\u6210\u5DF2\u64A4\u9500\u6216\u5E94\u7528\uFF0C\u4E0D\u80FD\u91CD\u653E\u3002");
    let current2;
    try {
      current2 = await this.target(row.target.viewId, row.target.pageId, row.target.moduleId);
    } catch (error) {
      if (error.code === "generation-target-invalid") fail7("generation-target-changed", "\u539F\u751F\u6210\u6A21\u5757\u5DF2\u88AB\u66FF\u6362\u6216\u79FB\u9664\u3002");
      throw error;
    }
    if (hash2(targetIdentity(current2.value)) !== hash2(targetIdentity(row.target))) fail7("generation-target-changed", "\u751F\u6210\u76EE\u6807\u3001\u6A21\u5757\u914D\u7F6E\u6216\u5E94\u7528\u4FEE\u8BA2\u5DF2\u66F4\u6362\uFF0C\u4FDD\u7559\u65E7\u7ED3\u679C\u4F46\u62D2\u7EDD\u8986\u76D6\u3002");
    return current2;
  }
  async validateTask(task) {
    const row = await this.find(task.preparation.id);
    await this.current(row);
    if (row.taskId !== task.id || row.sessionId !== task.sessionId || row.bindingRevision !== task.bindingRevision) fail7("generation-task-changed", "\u751F\u6210\u4EFB\u52A1\u4E0E\u539F\u751F\u4F1A\u8BDD\u4E0D\u5339\u914D\u3002");
  }
  async describe(input) {
    const target = await this.target(input.viewId, input.pageId, input.moduleId), { definition } = await this.roles.definition(target.context.instance.id, target.module.roleId), state2 = await this.roles.read(target.context.instance.id, target.module.roleId), approvedRoot = await realpath2(definition.creation.cwd), bindingRoot = state2.binding ? await realpath2(state2.binding.creation.cwd) : null;
    const value = { target: target.value, roleId: target.module.roleId, roleFingerprint: hash2(definition), approvedRoot, bindingRoot, ready: state2.binding?.phase === "ready" && !state2.unavailable && bindingRoot === approvedRoot, sessionId: state2.binding?.sessionId ?? null, bindingRevision: state2.binding?.revision ?? 0, unavailableCode: state2.unavailable?.code ?? null };
    return { ...value, confirmationToken: hash2(value) };
  }
  prepare(input) {
    return this.gate.run(async () => {
      if (input.rootConfirmed !== true) fail7("generation-root-confirmation", "\u8BF7\u5728\u6A21\u5757\u5185\u786E\u8BA4\u8BE5\u89D2\u8272\u5DF2\u767B\u8BB0\u7684\u5DE5\u4F5C\u76EE\u5F55\u4F5C\u4E3A\u8F93\u51FA\u6839\u3002");
      if (typeof input.description !== "string" || !input.description.trim() || input.description.length > 1e4) fail7("generation-description", "\u8BF7\u8F93\u5165\u751F\u6210\u6216\u8FFD\u6539\u8981\u6C42\uFF0C\u6700\u591A10000\u5B57\u3002");
      const described = await this.describe(input);
      if (described.unavailableCode) fail7("generation-role-unavailable", "\u5F53\u524D\u89D2\u8272\u80FD\u529B\u6216\u539F\u751F\u7ED1\u5B9A\u4E0D\u53EF\u7528\uFF0C\u5C1A\u672A\u521B\u5EFA\u8F93\u51FA\u76EE\u5F55\u6216\u4EFB\u52A1\u3002");
      if (!described.ready) fail7("role-not-ready", "\u8BF7\u5148\u6062\u590D\u5F53\u524D\u539F\u751F\u89D2\u8272\u4F1A\u8BDD\u53CA\u5DF2\u767B\u8BB0\u76EE\u5F55\u3002");
      if (input.confirmationToken !== described.confirmationToken) fail7("generation-confirmation-changed", "\u76EE\u6807\u3001\u914D\u65B9\u3001\u89D2\u8272\u4F1A\u8BDD\u6216\u76EE\u5F55\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u5E76\u786E\u8BA4\u5F53\u524D\u76EE\u5F55\u3002");
      const target = await this.target(input.viewId, input.pageId, input.moduleId), { definition } = await this.roles.definition(target.context.instance.id, target.module.roleId), roleState2 = await this.roles.read(target.context.instance.id, target.module.roleId), binding = roleState2.binding;
      if (roleState2.unavailable) fail7("generation-role-unavailable", "\u5F53\u524D\u89D2\u8272\u80FD\u529B\u6216\u539F\u751F\u7ED1\u5B9A\u4E0D\u53EF\u7528\u3002");
      if (binding?.phase !== "ready") fail7("role-not-ready", "\u8BF7\u5148\u5728\u5E94\u7528\u89D2\u8272\u4E2D\u521B\u5EFA\u539F\u751F\u4F1A\u8BDD\u3002");
      const root = await realpath2(definition.creation.cwd), bindingRoot = await realpath2(binding.creation.cwd);
      if (root !== described.approvedRoot || bindingRoot !== described.bindingRoot || binding.sessionId !== described.sessionId || binding.revision !== described.bindingRevision || hash2(definition) !== described.roleFingerprint || hash2(target.value) !== hash2(described.target)) fail7("generation-confirmation-changed", "\u786E\u8BA4\u540E\u89D2\u8272\u3001\u76EE\u5F55\u6216\u76EE\u6807\u518D\u6B21\u6539\u53D8\uFF0C\u5C1A\u672A\u521B\u5EFA\u8F93\u51FA\u76EE\u5F55\u6216\u4EFB\u52A1\u3002");
      if (bindingRoot !== root) fail7("generation-root-changed", "\u539F\u751F\u89D2\u8272\u76EE\u5F55\u5DF2\u6539\u53D8\u3002");
      await this.store.read();
      const id4 = randomUUID8(), base = join5(root, ".worktable-generated");
      await mkdir2(base, { recursive: true });
      const canonicalBase = await realpath2(base), baseRel = relative(root, canonicalBase);
      if (!baseRel || baseRel.startsWith("..") || isAbsolute5(baseRel)) fail7("generation-output-outside", "\u751F\u6210\u76EE\u5F55\u94FE\u63A5\u8D8A\u51FA\u5DF2\u6279\u51C6\u6839\u3002");
      const outputDir = join5(canonicalBase, id4);
      await mkdir2(outputDir);
      if (await realpath2(outputDir) !== outputDir) fail7("generation-output-outside", "\u8F93\u51FA\u76EE\u5F55\u8EAB\u4EFD\u5DF2\u6539\u53D8\u3002");
      const manifestPath = join5(outputDir, "result.json");
      const row = { id: id4, status: "preparing", target: target.value, root, rootConfirmed: true, confirmationToken: input.confirmationToken, outputDir, manifestPath, roleId: target.module.roleId, sessionId: binding.sessionId, bindingRevision: binding.revision, description: input.description, createdAt: Date.now() };
      await this.change((data) => {
        for (const old of data.generations) if (old.target.instanceId === row.target.instanceId && old.target.pageId === row.target.pageId && old.target.moduleId === row.target.moduleId && !["revoked", "applied"].includes(old.status)) {
          old.status = "revoked";
          old.notice = "\u5DF2\u7531\u65B0\u7684\u751F\u6210\u8BF7\u6C42\u53D6\u4EE3\u3002";
        }
        data.generations.push(row);
        return row;
      });
      const task = await this.tasks.prepare({ viewId: input.viewId, roleId: row.roleId, text: input.description, contexts: [] }, { kind: "module-generation", id: id4 });
      const text6 = input.description + "\n\n\u751F\u6210\u4EA7\u7269\u5408\u540C\uFF08\u4EC5\u5F53\u524D\u9879\u76EE\u6839\uFF0C\u4E0D\u8BFB\u53D6\u5176\u4ED6\u9879\u76EE\uFF09\uFF1A" + JSON.stringify({ generationId: id4, taskId: task.id, sessionId: task.sessionId, target: row.target, approvedRoot: root, outputDir, manifestPath }) + "\n\u5728\u8F93\u51FA\u76EE\u5F55\u5199\u5165\u9875\u9762HTML\u5E76\u6700\u7EC8\u5199\u5165result.json\uFF0C\u683C\u5F0F\uFF1A" + JSON.stringify({ schema: 2, generationId: id4, taskId: task.id, sessionId: task.sessionId, artifactPath: join5(outputDir, "page.html") }) + "\u3002schema2\u4E0D\u586B\u5199sha256\uFF1BHost\u5728\u7528\u6237\u9884\u89C8\u65F6\u8BFB\u53D6HTML\u771F\u5B9E\u5B57\u8282\u8BA1\u7B97\u5E76\u9501\u5B9ASHA256\uFF0C\u65E0\u9700shell\u6216\u8BF7\u6C42\u7528\u6237\u624B\u7B97\u3002\u4E0D\u8981\u76F4\u63A5\u4FEE\u6539\u5E94\u7528\u914D\u65B9\uFF1B\u7531\u7528\u6237\u9884\u89C8\u540E\u663E\u5F0F\u5E94\u7528\u5230\u8349\u7A3F\u3002";
      const edited = await this.tasks.edit(task.id, task.revision, { text: text6, contexts: [] });
      return this.change((data) => {
        const saved = data.generations.find((item) => item.id === id4);
        Object.assign(saved, { taskId: task.id, taskRevision: edited.revision, status: "prepared" });
        return saved;
      });
    });
  }
  revoke(id4, notice = "\u5DF2\u64A4\u9500\u751F\u6210\u7ED3\u679C\u5E94\u7528\u6743\uFF1B\u539F\u751F\u4F1A\u8BDD\u548C\u6587\u4EF6\u4FDD\u7559\u3002") {
    this.revoked.add(id4);
    return this.change((data) => {
      const row = data.generations.find((row2) => row2.id === id4);
      if (!row) fail7("generation-missing", "\u751F\u6210\u8BB0\u5F55\u4E0D\u5B58\u5728\u3002");
      row.applicationRevoked = true;
      row.notice = notice;
      if (row.status !== "applied") row.status = "revoked";
      return row;
    });
  }
  async validateBinding(binding, recipe) {
    if (!recipe || binding.draft.structureSha256 !== generatedStructure(recipe, binding.pageId, binding.moduleId)) fail7("generation-structure-changed", "\u5F85\u542F\u7528\u6A21\u5757\u914D\u7F6E\u6216\u89D2\u8272\u58F0\u660E\u5DF2\u66F4\u6362\uFF1B\u4FDD\u7559\u5F53\u524D\u8FD0\u884C\u4EA7\u7269\uFF0C\u8BF7\u6309\u65B0\u76EE\u6807\u91CD\u65B0\u751F\u6210\u3002");
    const row = await this.find(binding.draft.generationId);
    if (row.applicationRevoked || this.revoked.has(row.id)) fail7("generation-revoked", "\u8BE5\u5F85\u542F\u7528\u751F\u6210\u5DF2\u505C\u6B62\u6216\u64A4\u9500\uFF0C\u5F53\u524Dactive\u7ED3\u679C\u4FDD\u7559\u3002");
    if (!["applied", "applying"].includes(row.status) || !row.preview || row.target.instanceId !== binding.instanceId || row.target.appId !== binding.appId || row.target.pageId !== binding.pageId || row.target.moduleId !== binding.moduleId || row.preview.artifactSha256 !== binding.draft.artifactSha256) fail7("generation-binding-changed", "\u5F85\u542F\u7528\u751F\u6210\u7684\u5F52\u5C5E\u6216hash\u4E0D\u7B26\u3002");
    await this.nativeResult(row, false);
    const output = await this.output(row);
    if (output.artifactSha256 !== row.preview.artifactSha256 || output.manifestSha256 !== row.preview.manifestSha256) fail7("generation-output-changed", "\u5F85\u542F\u7528\u4EA7\u7269\u5728\u5E94\u7528\u8349\u7A3F\u540E\u5DF2\u6539\u53D8\uFF1B\u5F53\u524Dactive\u7ED3\u679C\u4FDD\u7559\u3002");
  }
  async nativeResult(row, checkTarget = true) {
    const task = await this.tasks.find(row.taskId);
    if (checkTarget) await this.validateTask(task);
    else if (task.preparation?.id !== row.id || task.sessionId !== row.sessionId || task.bindingRevision !== row.bindingRevision) fail7("generation-task-changed", "\u5DF2\u5E94\u7528\u751F\u6210\u7684\u4EFB\u52A1\u5173\u8054\u5DF2\u6539\u53D8\u3002");
    await this.roles.resolve(row.target.instanceId, row.roleId, row.sessionId, row.bindingRevision);
    if (task.stopRequestedAt || task.status === "discarded") fail7("generation-stopped", "\u5DF2\u505C\u6B62\u6216\u653E\u5F03\u4EFB\u52A1\uFF0C\u7ED3\u679C\u4E0D\u80FD\u5E94\u7528\u3002");
    if (!task.requestId || !["accepted", "unknown"].includes(task.status)) fail7("generation-not-submitted", "\u751F\u6210\u4EFB\u52A1\u5C1A\u672A\u53D6\u5F97\u539F\u751F\u51C6\u5165\uFF0C\u4E0D\u80FD\u63A5\u6536\u7ED3\u679C\u3002");
    if (typeof this.inspectNative !== "function") fail7("generation-native-unavailable", "\u539F\u751F\u6301\u4E45\u8F68\u8FF9\u68C0\u67E5\u4E0D\u53EF\u7528\uFF1B\u4E0D\u4F1A\u4ECE\u7A7A\u95F2\u6216\u672A\u8BFB\u63A8\u65AD\u6210\u529F\u3002");
    const snapshot = await this.inspectNative(row.sessionId), events = snapshot?.events;
    if (!Array.isArray(events)) fail7("generation-native-unavailable", "\u539F\u751F\u8F68\u8FF9\u65E0\u6CD5\u6838\u9A8C\u3002");
    const message = events.findIndex((event) => event.type === "user/message" && event.data?.source?.kind === "user" && event.data.source.rpcId === task.requestId);
    if (message < 0) fail7("generation-native-pending", "\u5C1A\u672A\u89C2\u5BDF\u5230\u672C\u8BF7\u6C42\u8FDB\u5165\u539F\u751F\u8F68\u8FF9\u3002");
    const start = events.slice(0, message).findLast((event) => event.type === "turn/start"), end = events.slice(message + 1).find((event) => event.type === "turn/end" && event.data?.turn === start?.data?.turn);
    if (!end) fail7("generation-native-pending", "\u6B64\u539F\u751F\u8BF7\u6C42\u5C1A\u65E0\u660E\u786E\u7ED3\u675F\u4E8B\u5B9E\uFF1B\u8BF7\u5904\u7406\u539F\u751F\u95EE\u9898\u3001\u5BA1\u6279\u6216\u7EE7\u7EED\u7B49\u5F85\u3002");
    if (end.data.reason?.kind !== "completed") {
      await this.revoke(row.id, "\u539F\u751F\u5BF9\u5E94\u56DE\u5408\u7ED3\u675F\u539F\u56E0\u4E3A " + String(end.data.reason?.kind ?? "unknown") + "\uFF0C\u65E7\u7ED3\u679C\u4E0D\u80FD\u5E94\u7528\u3002");
      fail7("generation-native-stopped", "\u5BF9\u5E94\u539F\u751F\u56DE\u5408\u5DF2\u4E2D\u6B62\u3001\u5931\u8D25\u6216\u539F\u56E0\u672A\u77E5\uFF0C\u7ED3\u679C\u4E0D\u80FD\u5E94\u7528\u3002");
    }
    return task;
  }
  async boundedFile(path, root, limit) {
    const canonicalRoot = await realpath2(root), canonical = await realpath2(path), rel = relative(canonicalRoot, canonical);
    if (!rel || rel.startsWith("..") || isAbsolute5(rel)) fail7("generation-output-outside", "\u4EA7\u7269\u5FC5\u987B\u4F4D\u4E8E\u672C\u751F\u6210\u5DF2\u6279\u51C6\u7684\u8F93\u51FA\u76EE\u5F55\u5185\u3002");
    let handle;
    try {
      handle = await open2(canonical, "r");
      const before = await handle.stat();
      if (!before.isFile() || before.size > limit) fail7("generation-output-size", "\u751F\u6210\u6587\u4EF6\u4E0D\u662F\u666E\u901A\u6587\u4EF6\u6216\u8D85\u8FC7\u5927\u5C0F\u9650\u5236\u3002");
      const bytes = await handle.readFile();
      const after = await handle.stat();
      if (bytes.length > limit || before.size !== after.size || before.mtimeMs !== after.mtimeMs || await realpath2(path) !== canonical || await realpath2(root) !== canonicalRoot) fail7("generation-output-changed", "\u8BFB\u53D6\u671F\u95F4\u751F\u6210\u6587\u4EF6\u6216\u76EE\u5F55\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u68C0\u67E5\u3002");
      return { bytes, canonical, sha256: createHash3("sha256").update(bytes).digest("hex") };
    } finally {
      await handle?.close();
    }
  }
  async output(row) {
    if (await realpath2(row.root) !== row.root) fail7("generation-root-changed", "\u5DF2\u6279\u51C6\u8F93\u51FA\u6839\u5DF2\u6539\u53D8\u3002");
    const rootRel = relative(row.root, await realpath2(row.outputDir));
    if (!rootRel || rootRel.startsWith("..") || isAbsolute5(rootRel)) fail7("generation-output-outside", "\u8F93\u51FA\u76EE\u5F55\u5DF2\u8D8A\u51FA\u5DF2\u6279\u51C6\u6839\u3002");
    const manifest = await this.boundedFile(row.manifestPath, row.outputDir, 16384);
    let value;
    try {
      value = JSON.parse(manifest.bytes.toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      fail7("generation-manifest-invalid", "\u751F\u6210\u6E05\u5355\u4E0D\u662F\u6709\u6548JSON\u3002");
    }
    if (![1, 2].includes(value.schema) || value.generationId !== row.id || value.taskId !== row.taskId || value.sessionId !== row.sessionId || typeof value.artifactPath !== "string" || !isAbsolute5(value.artifactPath) || ![".html", ".htm"].includes(extname(value.artifactPath).toLowerCase()) || (value.schema === 1 ? typeof value.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(value.sha256) : Object.hasOwn(value, "sha256"))) fail7("generation-manifest-mismatch", "\u6E05\u5355\u8EAB\u4EFD\u3001\u7C7B\u578B\u6216\u54C8\u5E0C\u4E0D\u5339\u914D\uFF1B\u4E0D\u4F1A\u731C\u6D4B\u5176\u4ED6\u8F93\u51FA\u3002");
    const artifact = await this.boundedFile(value.artifactPath, row.outputDir, 1024 * 1024);
    if (value.schema === 1 && artifact.sha256 !== value.sha256) fail7("generation-output-hash", "HTML\u5B9E\u9645\u5B57\u8282\u4E0E\u6E05\u5355SHA256\u4E0D\u7B26\u3002");
    return { html: artifact.bytes.toString("utf8"), artifactPath: artifact.canonical, artifactSha256: artifact.sha256, manifestSha256: manifest.sha256 };
  }
  preview(id4) {
    return this.gate.run(async () => {
      const row = await this.find(id4);
      await this.current(row);
      const task = await this.nativeResult(row), output = await this.output(row);
      const current2 = await this.current(row);
      await this.nativeResult(row);
      const saved = await this.change((data) => {
        const saved2 = data.generations.find((item) => item.id === id4);
        if (saved2.status === "revoked") fail7("generation-revoked", "\u751F\u6210\u5DF2\u64A4\u9500\u3002");
        Object.assign(saved2, { status: "preview", requestId: task.requestId, preview: { recipeRevision: current2.row.revision, artifactPath: output.artifactPath, artifactSha256: output.artifactSha256, manifestSha256: output.manifestSha256 } });
        return saved2;
      });
      return { ...saved, html: output.html };
    });
  }
  apply(input) {
    return this.gate.run(async () => {
      if (input.confirmed !== true) fail7("generation-confirmation", "\u8BF7\u9884\u89C8\u540E\u660E\u786E\u786E\u8BA4\u5E94\u7528\u5230\u8349\u7A3F\uFF1B\u8FD0\u884C\u7248\u672C\u4ECD\u987B\u5355\u72EC\u542F\u7528\u3002");
      const row = await this.find(input.id), current2 = await this.current(row);
      if (row.status !== "preview" || !row.preview) fail7("generation-preview-required", "\u8BF7\u5148\u68C0\u67E5\u5E76\u9884\u89C8\u5F53\u524D\u7ED3\u679C\u3002");
      if (input.expectedRevision !== current2.row.revision || input.expectedRevision !== row.preview.recipeRevision) fail7("generation-target-changed", "\u8349\u7A3F\u5DF2\u6539\u53D8\uFF0C\u4E0D\u80FD\u5E94\u7528\u65E7\u7ED3\u679C\u3002");
      await this.nativeResult(row);
      const output = await this.output(row);
      if (output.artifactSha256 !== row.preview.artifactSha256 || output.manifestSha256 !== row.preview.manifestSha256) fail7("generation-output-changed", "\u9884\u89C8\u540E\u7684\u6587\u4EF6\u5DF2\u6539\u53D8\uFF0C\u8BF7\u91CD\u65B0\u9884\u89C8\u3002");
      const recipe = structuredClone(current2.row.draft), module = recipe.pages.find((page) => page.id === row.target.pageId).modules.find((module2) => module2.id === row.target.moduleId);
      module.config = { ...module.config, managedGeneration: true };
      delete module.config.artifactPath;
      delete module.config.generationId;
      delete module.config.artifactSha256;
      await this.change((data) => {
        const saved2 = data.generations.find((item) => item.id === row.id);
        if (saved2.status === "revoked") fail7("generation-revoked", "\u751F\u6210\u5DF2\u64A4\u9500\u3002");
        saved2.status = "applying";
        saved2.applyIntent = { recipeSha256: hash2(recipe), structureSha256: generatedStructure(recipe, row.target.pageId, row.target.moduleId), expectedRevision: input.expectedRevision };
        return saved2;
      });
      const saved = await this.compositions.save({ appId: row.target.appId, expectedRevision: input.expectedRevision, recipe }, (data) => {
        if (this.revoked.has(row.id)) fail7("generation-revoked", "\u505C\u6B62\u6216\u64A4\u9500\u5DF2\u5148\u4E8E\u8349\u7A3F\u63D0\u4EA4\u751F\u6548\u3002");
        putGeneratedDraft(data, row.target, { generationId: row.id, artifactSha256: output.artifactSha256, structureSha256: generatedStructure(recipe, row.target.pageId, row.target.moduleId) });
      });
      return this.change((data) => {
        const savedGeneration = data.generations.find((item) => item.id === row.id);
        Object.assign(savedGeneration, { status: "applied", appliedRevision: saved.revision });
        return savedGeneration;
      });
    });
  }
  recover(input) {
    return this.gate.run(async () => {
      if (input.confirmed !== true) fail7("generation-confirmation", "\u8BF7\u660E\u786E\u6838\u5BF9\u6062\u590D\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u5E94\u7528\u3001\u542F\u7528\u6216\u91CD\u53D1\u3002");
      const row = await this.find(input.id);
      if (row.status !== "applying" || row.applicationRevoked || this.revoked.has(row.id)) fail7("generation-recovery-denied", "\u5F53\u524D\u8BB0\u5F55\u4E0D\u5141\u8BB8\u6062\u590D\uFF1B\u5DF2\u505C\u6B62\u6216\u64A4\u9500\u7684\u7ED3\u679C\u4FDD\u7559\u4F46\u4E0D\u80FD\u91CD\u65B0\u5E94\u7528\u3002");
      await this.nativeResult(row, false);
      const output = await this.output(row);
      if (!row.preview || output.artifactSha256 !== row.preview.artifactSha256 || output.manifestSha256 !== row.preview.manifestSha256) fail7("generation-output-changed", "\u539F\u9884\u89C8\u6587\u4EF6\u6216\u6E05\u5355\u5DF2\u6539\u53D8\uFF0C\u6062\u590D\u88AB\u963B\u6B62\u3002");
      const current2 = await this.target(row.target.viewId, row.target.pageId, row.target.moduleId), snapshot = await this.applications.snapshot(), slot2 = generatedSlot(snapshot, row.target.instanceId, row.target.pageId, row.target.moduleId);
      let committed = false;
      if (slot2?.draft?.generationId === row.id) {
        if (!row.applyIntent || hash2(current2.row.draft) !== row.applyIntent.recipeSha256 || slot2.draft.artifactSha256 !== output.artifactSha256 || slot2.draft.structureSha256 !== row.applyIntent.structureSha256 || generatedStructure(current2.row.draft, row.target.pageId, row.target.moduleId) !== row.applyIntent.structureSha256) fail7("generation-recovery-unknown", "\u5DF2\u6709\u8349\u7A3F\u5F15\u7528\u4F46\u63D0\u4EA4\u8EAB\u4EFD\u6216\u7ED3\u6784\u65E0\u6CD5\u5B8C\u6574\u6838\u5B9E\uFF0C\u4FDD\u7559\u73B0\u72B6\u5E76\u963B\u6B62\u91CD\u653E\u3002");
        committed = true;
      } else {
        if (slot2?.active?.generationId === row.id || hash2(targetIdentity(current2.value)) !== hash2(targetIdentity(row.target))) fail7("generation-target-changed", "\u5F53\u524D\u76EE\u6807\u6216\u7ED1\u5B9A\u4E0E\u539F\u8BB0\u5F55\u4E0D\u7B26\uFF0C\u4E0D\u80FD\u63A8\u65AD\u672A\u63D0\u4EA4\u6216\u91CD\u653E\u3002");
      }
      await this.nativeResult(row, false);
      return this.change((data) => {
        const saved = data.generations.find((item) => item.id === row.id);
        if (saved.status !== "applying" || saved.applicationRevoked || this.revoked.has(row.id)) fail7("generation-recovery-denied", "\u6062\u590D\u524D\u5DF2\u505C\u6B62\u6216\u64A4\u9500\uFF0C\u4FDD\u7559\u7ED3\u679C\u3002");
        saved.status = committed ? "applied" : "prepared";
        saved.notice = committed ? "\u5DF2\u6838\u5B9E\u6B64\u524D\u8349\u7A3F\u63D0\u4EA4\uFF1B\u4EC5\u786E\u8BA4\u8BB0\u5F55\uFF0C\u4E0D\u91CD\u590D\u4FDD\u5B58\u6216\u542F\u7528\u3002" : "\u5DF2\u6838\u5B9E\u8BE5\u751F\u6210\u672A\u63D0\u4EA4\u5230\u8349\u7A3F\uFF1B\u8BF7\u91CD\u65B0\u9884\u89C8\uFF0C\u518D\u660E\u786E\u5E94\u7528\uFF0C\u4E0D\u4F1A\u91CD\u53D1\u539F\u751F\u4EFB\u52A1\u3002";
        saved.recovery = { checkedAt: Date.now(), outcome: committed ? "confirmed-applied" : "not-committed", recipeRevision: current2.row.revision };
        if (committed) saved.appliedRevision = current2.row.revision;
        return saved;
      });
    });
  }
  async artifact(viewId, pageId, moduleId) {
    const context = await this.applications.resolveView(viewId);
    await this.applications.assertEnabled(context.instance.appId);
    const snapshot = await this.applications.snapshot(), recipe = snapshot.compositions?.find((row2) => row2.appId === context.instance.appId)?.running, viewPage = context.view.type === "page" ? recipe?.pages[0]?.id : context.view.type.slice(5), module = recipe?.pages.find((page) => page.id === pageId)?.modules.find((module2) => module2.id === moduleId);
    if (viewPage !== pageId || module?.type !== "custom" || module.config?.managedGeneration !== true) fail7("generation-artifact-denied", "\u5F53\u524D\u8FD0\u884C\u9875\u9762\u7684\u7A33\u5B9A\u6A21\u5757\u4E0D\u518D\u63D0\u4F9B\u53D7\u7BA1\u751F\u6210\u3002");
    const binding = generatedSlot(snapshot, context.instance.id, pageId, moduleId)?.active;
    if (!binding) fail7("generation-not-active", "\u5F53\u524D\u5B9E\u4F8B\u5C1A\u672A\u663E\u5F0F\u542F\u7528\u81EA\u5DF1\u7684\u751F\u6210\u7ED3\u679C\uFF1B\u4E0D\u4F1A\u7EE7\u627F\u5176\u4ED6\u5B9E\u4F8B\u7684\u4EA7\u7269\u3002");
    if (binding.structureSha256 !== generatedStructure(recipe, pageId, moduleId)) fail7("generation-structure-changed", "\u5F53\u524D\u6A21\u5757\u914D\u7F6E\u6216\u89D2\u8272\u58F0\u660E\u4E0D\u518D\u5339\u914D\u5DF2\u542F\u7528\u751F\u6210\u3002");
    const row = await this.find(binding.generationId);
    if (row.target.instanceId !== context.instance.id || row.target.pageId !== pageId || row.target.moduleId !== moduleId || !row.preview || binding.artifactSha256 !== row.preview.artifactSha256) fail7("generation-artifact-denied", "\u5DF2\u542F\u7528\u7684\u751F\u6210\u5F52\u5C5E\u6216\u5B57\u8282\u5F15\u7528\u4E0D\u5339\u914D\u3002");
    const output = await this.output(row);
    if (output.artifactSha256 !== row.preview.artifactSha256 || output.manifestSha256 !== row.preview.manifestSha256) fail7("generation-output-changed", "\u5DF2\u542F\u7528\u4EA7\u7269\u5B57\u8282\u5DF2\u6539\u53D8\uFF0C\u62D2\u7EDD\u663E\u793A\uFF1B\u8BF7\u91CD\u65B0\u751F\u6210\u548C\u9884\u89C8\u3002");
    return { html: output.html, sha256: output.artifactSha256 };
  }
  async close() {
    await this.pending;
    this.closed = true;
    this.remove();
    this.removeGenerationOwner();
    await this.store.close();
  }
};

// src/framework/generation-host.mjs
function mountGenerations(ctx2) {
  let owner = null, closing = false;
  ctx2.inject(["worktableApplications", "worktableCompositions", "worktableTasks", "worktableRoles", "worktableAdmission", "profileContext", "connection", "connection.authentication", "sessionPersistence"], (child) => child.effect(async function* () {
    const service = new GenerationDirectory(join6(child.profileContext.dir, "worktable-platform", "generations.v1.json"), { applications: child.worktableApplications, compositions: child.worktableCompositions, tasks: child.worktableTasks, roles: child.worktableRoles, gate: child.worktableAdmission, inspectNative: async (id4) => {
      await child.sessionPersistence.flush();
      const handle = await child.sessionPersistence.open(id4, "read");
      try {
        return await handle.read();
      } finally {
        await handle.close();
      }
    } }), lifetime = new RequestLifetime(), runtime = { service, lifetime, connection: child.connection };
    owner = runtime;
    try {
      child.provide("worktableGenerations", service);
    } catch (error) {
      if (owner === runtime) owner = null;
      await service.close();
      throw error;
    }
    yield async () => {
      if (owner === runtime) owner = null;
      await lifetime.close(() => service.close());
    };
  }, "worktable generation owner"));
  ctx2.effect(() => ctx2.webServer.register({ kind: "exact", path: "/api/worktable/generations", handler: async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(value));
    }, runtime = owner;
    try {
      if (closing || !runtime) return send(503, { code: "generation-unavailable", error: "\u751F\u6210\u5F52\u5C5E\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF1B\u4EFB\u52A1\u548C\u4EA7\u7269\u4FDD\u7559\u3002" });
      const admission = runtime.connection.admit(req);
      if ("rejection" in admission) return send(admission.rejection, { code: "unauthorized", error: "\u8BF7\u767B\u5F55\u5F53\u524DDSH\u3002" });
      const value = await runtime.lifetime.run(async () => {
        if (req.method !== "POST") throw new GenerationError("method-not-allowed", "\u4EC5\u652F\u6301POST\u3002", 405);
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) throw new GenerationError("json-required", "\u9700\u8981JSON\u8BF7\u6C42\u3002", 415);
        const text6 = await readRequestText(req, 16384, () => new GenerationError("request-too-large", "\u751F\u6210\u8BF7\u6C42\u8FC7\u5927\u3002", 413), runtime.lifetime.controller.signal);
        let input;
        try {
          input = JSON.parse(text6);
        } catch {
          throw new GenerationError("invalid-request", "\u8BF7\u6C42\u4E0D\u662FJSON\u3002", 400);
        }
        if (!input || Array.isArray(input) || typeof input !== "object" || Object.keys(input).some((key2) => !["action", "viewId", "pageId", "moduleId", "description", "rootConfirmed", "confirmationToken", "id", "confirmed", "expectedRevision"].includes(key2))) throw new GenerationError("invalid-request", "\u4E0D\u80FD\u6307\u5B9A\u4EFB\u610Froot\u3001Session\u3001\u6587\u4EF6\u6216\u6A21\u578B\u53D1\u9001\u901A\u9053\u3002", 400);
        runtime.lifetime.check();
        const historical = input.action === "list" || input.action === "revoke", context = await (historical ? runtime.service.applications.resolveStoredView(input.viewId) : runtime.service.applications.resolveView(input.viewId));
        if (input.id) {
          const row = await runtime.service.find(input.id);
          if (row.target.instanceId !== context.instance.id) throw new GenerationError("generation-owner", "\u751F\u6210\u4E0D\u5C5E\u4E8E\u6B64\u5B9E\u4F8B\u3002", 403);
        }
        switch (input.action) {
          case "describe":
            return runtime.service.describe(input);
          case "list":
            return runtime.service.list(input.viewId);
          case "prepare":
            return runtime.service.prepare(input);
          case "preview":
            return runtime.service.preview(input.id);
          case "apply":
            return runtime.service.apply(input);
          case "recover":
            return runtime.service.recover(input);
          case "revoke":
            return runtime.service.revoke(input.id);
          case "artifact":
            return runtime.service.artifact(input.viewId, input.pageId, input.moduleId);
          default:
            throw new GenerationError("invalid-action", "\u4E0D\u652F\u6301\u6B64\u64CD\u4F5C\u3002", 400);
        }
      });
      send(200, value);
    } catch (error) {
      send(error.status ?? 500, { code: error.code ?? "generation-failed", error: error.status ? error.message : "\u751F\u6210\u68C0\u67E5\u5931\u8D25\uFF1B\u65E7\u8349\u7A3F\u3001\u4EA7\u7269\u548C\u539F\u751F\u8F68\u8FF9\u4FDD\u7559\u3002" });
    }
  } }), "worktable authenticated generation API");
  ctx2.effect(() => () => {
    closing = true;
  }, "worktable generation route retirement");
}

// src/framework/role-host.mjs
import { join as join7 } from "node:path";

// src/framework/capability-native.mjs
var WORKSPACE_BASE = "workspace-basic-v1";
var WORKSPACE_BASE_MODULES = Object.freeze(["@deepseek-ai/dsh-tool-fs", "@deepseek-ai/dsh-tool-fs-search", "@deepseek-ai/dsh-tool-ask-user", "@deepseek-ai/dsh-tool-skill", "@deepseek-ai/dsh-persona"]);
function managedAgentDefinition(row) {
  const plugins = [{ name: "@deepseek-ai/dsh-tool-skill" }, { name: "@deepseek-ai/dsh-persona", config: { prefix: row.content, suffix: row.skillIds.length ? "Use assigned Skills when relevant: " + row.skillIds.join(", ") : "" } }];
  if (row.baseComposition === WORKSPACE_BASE) plugins.unshift(...WORKSPACE_BASE_MODULES.slice(0, 3).map((name2) => name2 === "@deepseek-ai/dsh-tool-fs-search" ? { name: name2, config: { sampleOverCapGlobResults: false } } : { name: name2 }));
  else if (row.baseComposition !== void 0) reject2("base-unsupported", "Agent\u57FA\u7840\u80FD\u529B\u7248\u672C\u4E0D\u53D7\u652F\u6301\u3002");
  return { id: row.presetId, name: row.title, description: row.description, plugins };
}
async function assertManagedComposition(registry, row) {
  if (row.baseComposition !== WORKSPACE_BASE) reject2("base-required", "\u8BF7\u5728Agent\u7BA1\u7406\u4E2D\u663E\u5F0F\u9009\u62E9\u57FA\u7840\u80FD\u529B\u5E76\u4FDD\u5B58\uFF1B\u539F\u6709\u6307\u4EE4\u4E0E\u4F1A\u8BDD\u4FDD\u7559\u3002");
  if (typeof registry.compositionInventory !== "function") reject2("composition-unavailable", "\u5F53\u524D\u5BBF\u4E3B\u7F3A\u5C11rc.2\u516C\u5F00\u80FD\u529B\u7EC4\u5408\u68C0\u67E5\u63A5\u53E3\u3002");
  const inventory = (await registry.compositionInventory()).find((preset) => preset.id === row.presetId);
  const rows = Array.isArray(inventory?.rows) ? inventory.rows : [];
  if (!inventory || inventory.broken || WORKSPACE_BASE_MODULES.some((name2) => !rows.some((plugin) => plugin.moduleName === name2 && plugin.enabled === true && plugin.fiberState === 2))) {
    const facts = WORKSPACE_BASE_MODULES.map((name2) => {
      const plugin = rows.find((plugin2) => plugin2.moduleName === name2), label = name2.replace("@deepseek-ai/", "");
      if (!plugin) return label + ": missing";
      const enabled = [true, false, "conditional"].includes(plugin.enabled) ? String(plugin.enabled) : "unknown";
      return label + ": enabled=" + enabled + ", state=" + (Number.isInteger(plugin.fiberState) ? plugin.fiberState : "none");
    }).join("; ");
    const broken = typeof inventory?.broken === "string" ? inventory.broken.replace(/[\r\n\t]+/g, " ").replace(/\b(api[_ -]?key|authorization|password|token|secret)\s*[:=]\s*(?:Bearer\s+)?[^\s,;]+/gi, "$1=<REDACTED>").slice(0, 360) : "";
    const observed = rows.slice(0, 5).map((plugin) => String(plugin.moduleName ?? "unknown").slice(0, 160) + ": enabled=" + ([true, false, "conditional"].includes(plugin.enabled) ? String(plugin.enabled) : "unknown") + ", state=" + (Number.isInteger(plugin.fiberState) ? plugin.fiberState : "none")).join("; ");
    reject2("composition-unavailable", ("\u539F\u751F\u57FA\u7840\u80FD\u529B\u672A\u5B8C\u6574\u6FC0\u6D3B\uFF1A\u9700\u8981\u6587\u4EF6\u8BFB\u5199\u3001\u68C0\u7D22\u3001\u63D0\u95EE\u4E0ESkill\u5DE5\u5177\u3002 [" + facts + "]" + (broken ? " \u539F\u751F\u8BCA\u65AD\uFF1A" + broken : "") + (observed ? " observed: " + observed : "")).slice(0, 1500));
  }
}

// src/framework/capabilities.mjs
var identity = (row) => JSON.stringify([row.kind, row.id]);
var CapabilityDirectory = class {
  constructor(store, native, gate = new AdmissionGate()) {
    this.gate = gate;
    this.store = store;
    this.native = native;
    this.private = /* @__PURE__ */ new Map();
    this.removers = /* @__PURE__ */ new Map();
    this.failures = /* @__PURE__ */ new Map();
    this.pending = Promise.resolve();
    this.closing = false;
  }
  async list(appId) {
    const rows = (await this.store.snapshot()).capabilities.map((row) => ({ ...row, ...this.failures.has(identity(row)) ? { unavailable: this.failures.get(identity(row)) } : {} }));
    return structuredClone([...rows, ...appId ? this.private.get(appId) ?? [] : []]);
  }
  contribute(appId, definitions) {
    if (this.private.has(appId) || !Array.isArray(definitions)) reject2("capability-conflict", "\u79C1\u6709\u80FD\u529B\u91CD\u590D\u58F0\u660E\u3002");
    const seen = /* @__PURE__ */ new Set();
    const rows = definitions.map((row) => {
      if (!["agent", "skill"].includes(row.kind) || typeof row.id !== "string" || !row.id.trim() || seen.has(identity(row)) || (row.kind === "agent" ? !row.presetId : !row.provider)) reject2("capability-invalid", "\u79C1\u6709\u80FD\u529B\u5FC5\u987B\u58F0\u660E\u539F\u751F\u8EAB\u4EFD\u4E0Eprovider\u3002");
      seen.add(identity(row));
      return { ...structuredClone(row), source: "application", ownerAppId: appId };
    });
    this.private.set(appId, rows);
    return () => {
      if (this.private.get(appId) === rows) this.private.delete(appId);
    };
  }
  async install(row, verify = false) {
    const key2 = identity(row);
    this.failures.delete(key2);
    if (!row.enabled) return;
    let remove;
    try {
      if (row.kind === "agent") remove = await this.native.agentPresets.register(managedAgentDefinition(row));
      else remove = this.native.skills.register({ name: row.id, description: row.description || row.title, content: row.content, source: "runtime", provider: row.provider, invocation: { userInvocable: row.userInvocable, modelInvocable: row.modelInvocable } });
      this.removers.set(key2, remove);
      if (verify && row.kind === "agent") {
        if (row.baseComposition !== void 0) await assertManagedComposition(this.native.agentPresets, row);
        else {
          const preset = await this.native.agentPresets.resolve(row.presetId);
          if (preset.broken) reject2("agent-unavailable", "\u539F\u751FAgent\u4E0D\u53EF\u7528\uFF1A" + preset.broken);
        }
      }
    } catch (error) {
      try {
        await remove?.();
      } catch {
      }
      if (this.removers.get(key2) === remove) this.removers.delete(key2);
      this.failures.set(key2, { code: "capability-registration-failed", reason: error.message ?? "\u80FD\u529B\u6CE8\u518C\u5931\u8D25\uFF0C\u8BF7\u7F16\u8F91\u6216\u505C\u7528\u540E\u4FDD\u5B58\u3002" });
      throw error;
    }
  }
  /** Host activation must not call native diagnostics: those may await this same Loader activation. */
  async restore() {
    const rows = await this.list();
    for (const row of [...rows.filter((row2) => row2.kind === "skill"), ...rows.filter((row2) => row2.kind === "agent")]) {
      try {
        await this.install(row);
      } catch {
      }
    }
  }
  save(input, expectedRevision) {
    return this.gate.run(() => this.saveWithin(input, expectedRevision));
  }
  saveWithin(input, expectedRevision) {
    if (this.closing) return Promise.reject(new Error("Capabilities unavailable"));
    const task = this.pending.then(async () => {
      if (!["agent", "skill"].includes(input?.kind) || !/^[a-z][a-z0-9.-]{0,79}$/.test(input.id) || typeof input.title !== "string" || !input.title.trim() || input.title.length > 200 || typeof input.content !== "string" || !input.content.trim() || input.content.length > 64e3 || typeof input.enabled !== "boolean" || typeof input.userInvocable !== "boolean" || typeof input.modelInvocable !== "boolean") reject2("capability-invalid", "\u8BF7\u586B\u5199\u80FD\u529B\u6807\u8BC6\u3001\u540D\u79F0\u3001\u5185\u5BB9\u4E0E\u8C03\u7528\u8BB8\u53EF\u3002");
      if (input.kind === "agent" && input.baseComposition !== WORKSPACE_BASE) reject2("base-required", "\u8BF7\u663E\u5F0F\u9009\u62E9Agent\u57FA\u7840\u80FD\u529B\u3002");
      const all = await this.list(), old = all.find((row) => identity(row) === identity(input));
      if ((old?.revision ?? 0) !== expectedRevision) reject2("revision-conflict", "\u80FD\u529B\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u3002");
      const skillIds = input.kind === "agent" ? input.skillIds ?? [] : [];
      if (!Array.isArray(skillIds) || skillIds.some((id4) => typeof id4 !== "string" || !all.some((row) => row.kind === "skill" && row.id === id4))) reject2("skill-unmanaged", "Agent\u53EA\u80FD\u5F15\u7528Skills\u7BA1\u7406\u5165\u53E3\u5EFA\u7ACB\u7684Skill\u3002");
      if (input.kind === "skill" && !old) {
        const snapshot = await this.native.skills.snapshot();
        if (!snapshot.complete) reject2("catalog-incomplete", "Skills\u76EE\u5F55\u4E0D\u5B8C\u6574\u3002");
        if (snapshot.skills.some((row) => row.name === input.id)) reject2("skill-conflict", "\u539F\u751FSkill\u5DF2\u4F7F\u7528\u8FD9\u4E2A\u540D\u79F0\uFF0C\u8BF7\u9009\u62E9\u65B0\u6807\u8BC6\u3002");
      }
      const next = { kind: input.kind, id: input.id, title: input.title.trim(), description: typeof input.description === "string" ? input.description.slice(0, 4e3) : "", content: input.content, enabled: input.enabled, userInvocable: input.userInvocable, modelInvocable: input.modelInvocable, skillIds, source: "managed", revision: expectedRevision + 1, ...input.kind === "agent" ? { presetId: "worktable.managed." + input.id, baseComposition: input.baseComposition } : { provider: "worktable-managed" } };
      await this.removers.get(identity(next))?.();
      this.removers.delete(identity(next));
      try {
        await this.install(next, true);
        await this.store.change((data) => {
          const index = data.capabilities.findIndex((row) => identity(row) === identity(next));
          if (index < 0) data.capabilities.push(next);
          else data.capabilities[index] = next;
          return next;
        });
      } catch (error) {
        await this.removers.get(identity(next))?.();
        this.removers.delete(identity(next));
        if (old) {
          try {
            await this.install(old, true);
          } catch {
          }
        } else this.failures.delete(identity(next));
        throw error;
      }
      return next;
    });
    this.pending = task.catch(() => {
    });
    return task;
  }
  async record(reference, appId, invocation = "user") {
    if (!["user", "model"].includes(invocation)) reject2("invocation-invalid", "\u80FD\u529B\u8C03\u7528\u65B9\u5F0F\u65E0\u6548\u3002");
    if (!reference || !["agent", "skill"].includes(reference.kind) || !["managed", "application"].includes(reference.source)) reject2("capability-invalid", "\u80FD\u529B\u6765\u6E90\u65E0\u6548\u3002");
    if (reference.source === "application" && reference.ownerAppId !== appId) reject2("capability-owner", "\u5E94\u7528\u79C1\u6709\u80FD\u529B\u6240\u6709\u6743\u4E0D\u5339\u914D\u3002");
    const rows = reference.source === "managed" ? (await this.store.snapshot()).capabilities : this.private.get(appId) ?? [];
    const row = rows.find((row2) => row2.kind === reference.kind && row2.id === reference.id);
    if (!row) reject2("capability-missing", "\u80FD\u529B\u7F3A\u5931\uFF0C\u4E0D\u80FD\u81EA\u52A8\u66FF\u6362\u3002");
    if (reference.source === "managed" && this.failures.has(identity(row))) reject2("capability-unavailable", this.failures.get(identity(row)).reason);
    if (!row.enabled || !row[invocation === "model" ? "modelInvocable" : "userInvocable"]) reject2("capability-disabled", invocation === "model" ? "\u80FD\u529B\u5DF2\u505C\u7528\u6216\u4E0D\u5141\u8BB8\u6A21\u578B\u8C03\u7528\u3002" : "\u80FD\u529B\u5DF2\u505C\u7528\u6216\u4E0D\u5141\u8BB8\u7528\u6237\u8C03\u7528\u3002");
    return row;
  }
  async validate(reference, appId, cwd, invocation = "user") {
    await this.pending;
    const row = await this.record(reference, appId, invocation);
    try {
      if (row.kind === "agent") {
        const preset = await this.native.agentPresets.resolve(row.presetId);
        if (preset.broken) reject2("agent-unavailable", "\u539F\u751FAgent\u4E0D\u53EF\u7528\uFF1A" + preset.broken);
        if (row.source === "managed") await assertManagedComposition(this.native.agentPresets, row);
        return row;
      }
      const skill = await this.native.skills.get(row.id, { cwd });
      if (!skill || skill.provider !== row.provider || !skill.invocation[invocation === "model" ? "modelInvocable" : "userInvocable"]) reject2("skill-unavailable", "Skill\u7F3A\u5931\u3001\u6765\u6E90\u4E0D\u540C\u6216\u4E0D\u5141\u8BB8" + (invocation === "model" ? "\u6A21\u578B\u8C03\u7528\u3002" : "\u7528\u6237\u8C03\u7528\u3002"));
      return row;
    } catch (error) {
      if (reference.source === "managed" && row.kind === "agent") this.failures.set(identity(row), { code: error.code ?? "capability-unavailable", reason: error.message ?? "\u539F\u751F\u80FD\u529B\u4E0D\u53EF\u7528\u3002" });
      throw error;
    }
  }
  async validateRole(definition, appId) {
    const row = await this.validate(definition.agent, appId, definition.creation.cwd);
    const lease = await this.native.agentPresets.acquireScope(row.presetId);
    try {
      const snapshot = await this.native.skills.snapshot({ scope: lease.key, cwd: definition.creation.cwd });
      if (!snapshot.complete) reject2("catalog-incomplete", "\u89D2\u8272Skills\u76EE\u5F55\u4E0D\u5B8C\u6574\u3002");
      const references = [...definition.skills ?? [], ...(row.skillIds ?? []).map((id4) => ({ kind: "skill", source: "managed", id: id4 }))];
      for (const ref of references) {
        if (ref.kind !== "skill") reject2("capability-invalid", "\u89D2\u8272Skill\u5F15\u7528\u65E0\u6548\u3002");
        const record = await this.record(ref, appId, "model");
        const skill = await this.native.skills.get(record.id, { scope: lease.key, cwd: definition.creation.cwd });
        if (!skill || skill.provider !== record.provider || !skill.invocation.modelInvocable) reject2("skill-unavailable", "\u89D2\u8272Skill\u7F3A\u5931\u3001\u6765\u6E90\u4E0D\u540C\u6216\u4E0D\u5141\u8BB8\u6A21\u578B\u8C03\u7528\u3002");
      }
    } finally {
      await lease[Symbol.asyncDispose]();
    }
    return row;
  }
  dispose() {
    if (!this.disposePromise) {
      this.closing = true;
      this.disposePromise = this.gate.run(async () => {
        await this.pending;
        const results = await Promise.allSettled([...this.removers.values()].map((remove) => Promise.resolve().then(remove)));
        this.removers.clear();
        const failures = results.filter((row) => row.status === "rejected");
        if (failures.length) throw new AggregateError(failures.map((row) => row.reason), "\u90E8\u5206\u539F\u751F\u80FD\u529B\u91CA\u653E\u5931\u8D25\uFF1B\u5176\u4F59\u6E05\u7406\u5DF2\u5B8C\u6210\u3002");
      });
    }
    return this.disposePromise;
  }
};

// src/framework/role-native.mjs
import { isAbsolute as isAbsolute6, resolve as resolve2 } from "node:path";
import { realpathSync } from "node:fs";
var normalized = (path) => process.platform === "win32" ? resolve2(path).toLowerCase() : resolve2(path);
var same = (a, b) => {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (normalized(a) === normalized(b)) return true;
  try {
    return normalized(realpathSync.native(a)) === normalized(realpathSync.native(b));
  } catch {
    return false;
  }
};
var dirOf = (row) => {
  if (!row || typeof row !== "object") return null;
  try {
    const envs = ctx.workspaceRegistry?.environments;
    if (envs && typeof envs.mainDirectory === "function" && typeof row.defaultEnvironmentId === "string" && row.defaultEnvironmentId) {
      const dir = envs.mainDirectory(row.defaultEnvironmentId);
      if (typeof dir === "string" && dir) return dir;
    }
  } catch {
  }
  return typeof row.path === "string" ? row.path : null;
};
function createRoleAuthority(ctx2, capabilities) {
  const workspace = (cwd) => {
    const row = ctx2.workspaceRegistry.list().find((row2) => same(dirOf(row2), cwd));
    if (!row) reject2("workspace-unavailable", "\u8BF7\u5148\u5728\u539F\u751FDSH\u767B\u8BB0\u89D2\u8272\u5DE5\u4F5C\u76EE\u5F55\u3002");
    return row;
  };
  const hydrateLegacy = async (sessionId) => {
    const stored = await ctx2.sessionPersistence.stat(sessionId);
    if (!stored) reject2("session-missing", "\u89D2\u8272\u539F\u751F\u4F1A\u8BDD\u7F3A\u5931\uFF0C\u8BF7\u6062\u590D\u5386\u53F2\u6216\u660E\u786E\u66FF\u6362\u3002");
    if (stored.header?.id !== sessionId) reject2("native-identity", "\u89D2\u8272\u4F1A\u8BDD\u8EAB\u4EFD\u4E0D\u5339\u914D\u3002");
    if (stored.formatStatus === "migration-required") reject2("session-migration-required", "\u8BF7\u5148\u5728\u539F\u751FDSH\u5B8C\u6210\u4F1A\u8BDD\u8FC1\u79FB\u3002");
    if (stored.formatStatus !== void 0 && stored.formatStatus !== "current") reject2("native-identity", "\u539F\u751F\u4F1A\u8BDD\u683C\u5F0F\u672A\u77E5\u3002");
    const projection = await ctx2.sessionController.projections({ sessionId }, new AbortController().signal);
    if (!projection) reject2("session-missing", "\u89D2\u8272\u539F\u751F\u4F1A\u8BDD\u7F3A\u5931\uFF0C\u8BF7\u6062\u590D\u5386\u53F2\u6216\u660E\u786E\u66FF\u6362\u3002");
    if (projection.kind !== "sequenced") reject2("session-migration-required", "\u8BF7\u5148\u5728\u539F\u751FDSH\u5B8C\u6210\u4F1A\u8BDD\u8FC1\u79FB\u3002");
    const presetId = projection.values?.agentPreset, cwd = stored.header.cwd;
    if (typeof presetId !== "string" || !presetId || typeof cwd !== "string" || !isAbsolute6(cwd)) reject2("native-identity", "\u5386\u53F2\u4F1A\u8BDD\u7F3A\u5C11\u53EF\u9A8C\u8BC1\u7684Agent\u6216\u76EE\u5F55\u3002");
    const memberships = ctx2.workspaceRegistry.list().filter((row) => row.sessionIds.includes(sessionId));
    if (memberships.length > 1) reject2("native-conflict", "\u539F\u751F\u4F1A\u8BDD\u5DE5\u4F5C\u533A\u5F52\u5C5E\u51B2\u7A81\u3002");
    if (memberships.length !== 1 || !same(dirOf(memberships[0]), cwd)) reject2("workspace-membership", "\u89D2\u8272\u4F1A\u8BDD\u4E0D\u5728\u539F\u751F\u5DE5\u4F5C\u533A\u4E2D\u3002");
    return { sessionId, presetId, creation: { cwd } };
  };
  const existing = async (row) => {
    const stored = await ctx2.sessionPersistence.stat(row.sessionId);
    if (!stored) reject2("session-missing", "\u89D2\u8272\u539F\u751F\u4F1A\u8BDD\u7F3A\u5931\uFF0C\u8BF7\u6062\u590D\u5386\u53F2\u6216\u660E\u786E\u66FF\u6362\u3002");
    if (stored.header.id !== row.sessionId) reject2("native-identity", "\u89D2\u8272\u4F1A\u8BDD\u8EAB\u4EFD\u4E0D\u5339\u914D\u3002");
    if (stored.formatStatus === "migration-required") reject2("session-migration-required", "\u8BF7\u5148\u5728\u539F\u751FDSH\u5B8C\u6210\u4F1A\u8BDD\u8FC1\u79FB\u3002");
    const projection = await ctx2.sessionController.projections({ sessionId: row.sessionId }, new AbortController().signal);
    if (!projection) reject2("session-missing", "\u89D2\u8272\u539F\u751F\u4F1A\u8BDD\u7F3A\u5931\uFF0C\u8BF7\u6062\u590D\u5386\u53F2\u6216\u660E\u786E\u66FF\u6362\u3002");
    if (projection.kind !== "sequenced") reject2("session-migration-required", "\u8BF7\u5148\u5728\u539F\u751FDSH\u5B8C\u6210\u4F1A\u8BDD\u8FC1\u79FB\u3002");
    if (projection.values.agentPreset !== row.presetId) reject2("agent-changed", "\u89D2\u8272\u539F\u751F\u4F1A\u8BDDAgent\u5DF2\u6539\u53D8\uFF0C\u8BF7\u660E\u786E\u66FF\u6362\u3002");
    if (!same(stored.header.cwd, row.creation.cwd)) reject2("workspace-changed", "\u89D2\u8272\u539F\u751F\u4F1A\u8BDD\u76EE\u5F55\u5DF2\u6539\u53D8\u3002");
    if (!workspace(row.creation.cwd).sessionIds.includes(row.sessionId)) reject2("workspace-membership", "\u89D2\u8272\u4F1A\u8BDD\u4E0D\u5728\u539F\u751F\u5DE5\u4F5C\u533A\u4E2D\u3002");
    return { sessionId: row.sessionId, presetId: row.presetId, cwd: stored.header.cwd, status: "current" };
  };
  return {
    validate: async (definition, appId) => {
      workspace(definition.creation.cwd);
      return capabilities.validateRole(definition, appId);
    },
    validateExisting: existing,
    hydrateLegacy,
    validateLegacy: async (row, { allowMissing = false, creation } = {}) => {
      if (creation && !same(creation.cwd, row.creation.cwd)) reject2("workspace-changed", "\u65E7\u7ED1\u5B9A\u76EE\u5F55\u4E0E\u5E94\u7528\u58F0\u660E\u4E0D\u540C\uFF0C\u672A\u6539\u5199\u65E7\u4F1A\u8BDD\u76EE\u5F55\u3002");
      if (allowMissing && !await ctx2.sessionPersistence.stat(row.sessionId)) return { sessionId: row.sessionId, presetId: row.presetId, cwd: row.creation.cwd, status: "missing" };
      return existing(row);
    },
    validateAttachment: async (definition, sessionId) => existing({ sessionId, presetId: definition.presetId, creation: definition.creation }),
    recoverCreation: async (row) => {
      try {
        await existing(row);
      } catch (error) {
        if (error.code === "session-missing") reject2("creation-unknown", "\u539F\u751F\u521B\u5EFA\u7ED3\u679C\u672A\u77E5\uFF0C\u8BF7\u6838\u5BF9\u539F\u4F1A\u8BDD\u540E\u6062\u590D\u6216\u660E\u786E\u66FF\u6362\u3002");
        throw error;
      }
      await ctx2.sessionPersistence.flush();
      return row.sessionId;
    },
    create: async (row) => {
      const registered = workspace(row.creation.cwd);
      if (await ctx2.sessionPersistence.stat(row.sessionId)) reject2("native-conflict", "\u9884\u7559\u4F1A\u8BDD\u8EAB\u4EFD\u5DF2\u5B58\u5728\uFF0C\u8BF7\u6838\u5BF9\u540E\u6062\u590D\u6216\u660E\u786E\u66FF\u6362\u3002");
      let value;
      try {
        value = await ctx2.sessionController.create({ sessionId: row.sessionId, agentPreset: row.presetId, workspaceId: registered.id });
      } catch {
        reject2("creation-unknown", "\u539F\u751F\u521B\u5EFA\u7ED3\u679C\u672A\u77E5\uFF0C\u8BF7\u6838\u5BF9\u539F\u4F1A\u8BDD\u540E\u6062\u590D\u6216\u660E\u786E\u66FF\u6362\u3002");
      }
      if (value?.sessionId !== row.sessionId || value.agentPreset !== row.presetId) reject2("native-identity", "\u539F\u751F\u521B\u5EFA\u8FD4\u56DE\u4E86\u4E0D\u540C\u8EAB\u4EFD\u6216Agent\uFF0C\u8BF7\u6838\u5BF9\u539F\u751F\u4F1A\u8BDD\uFF1B\u672A\u81EA\u52A8\u91CD\u8BD5\u3002");
      await ctx2.sessionPersistence.flush();
      await existing(row);
      return value.sessionId;
    }
  };
}

// src/framework/role-host.mjs
function mountRoles(ctx2) {
  let owner = null, closing = false;
  ctx2.inject(["worktableAdmission", "profileContext", "connection", "connection.authentication", "worktableApplications", "sessionController", "sessionPersistence", "workspaceRegistry", "agentPresets", "skills"], (child) => {
    child.effect(async function* () {
      const store = await RoleStore.open(join7(child.profileContext.dir, "worktable-platform", "roles.v1.json"));
      const capabilities = new CapabilityDirectory(store, child, child.worktableAdmission);
      const roles = new RoleDirectory(store, child.worktableApplications, createRoleAuthority(child, capabilities), child.worktableAdmission);
      const lifetime = new RequestLifetime(), requests = lifetime.requests;
      const cleanup = async () => {
        capabilities.closing = true;
        roles.closing = true;
        await Promise.allSettled([capabilities.pending, roles.pending]);
        const results = await Promise.allSettled([capabilities.dispose(), roles.dispose()]);
        const errors = results.filter((row) => row.status === "rejected");
        if (errors.length) throw new AggregateError(errors.map((row) => row.reason), "\u89D2\u8272\u670D\u52A1\u5DF2\u7ED3\u675F\uFF1B\u90E8\u5206\u6E05\u7406\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8BCA\u65AD\u3002");
      };
      try {
        await capabilities.restore();
        const runtime = { roles, capabilities, connection: child.connection, requests, lifetime };
        child.provide("worktableCapabilities", capabilities);
        child.provide("worktableRoles", roles);
        owner = runtime;
        yield async () => {
          if (owner === runtime) owner = null;
          await lifetime.close(cleanup);
        };
      } catch (error) {
        try {
          await cleanup();
        } catch (cleanupError) {
          throw new AggregateError([error, cleanupError], "\u89D2\u8272\u542F\u52A8\u5931\u8D25\uFF1B\u6E05\u7406\u4E5F\u6709\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u5168\u90E8\u8BCA\u65AD\u3002");
        }
        throw error;
      }
    }, "worktable role and capability owner");
  });
  const remove = ctx2.webServer.register({ kind: "exact", path: "/api/worktable/roles", handler: async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const runtime = owner;
    if (!runtime || closing) return send(503, { error: "\u89D2\u8272\u4E0E\u80FD\u529B\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF1B\u539F\u5DE5\u4F5C\u53F0\u4ECD\u53EF\u4F7F\u7528\u3002" });
    const admitted = runtime.connection.admit(req);
    if ("rejection" in admitted) return send(admitted.rejection, { error: "\u8BF7\u5148\u767B\u5F55\u5F53\u524DDSH\u3002" });
    const task = (async () => {
      try {
        if (req.method !== "POST") return send(405, { error: "\u6B64\u5165\u53E3\u9700\u8981POST\u3002" });
        if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) return send(415, { error: "\u9700\u8981JSON\u8BF7\u6C42\u3002" });
        const text6 = await readRequestText(req, 131072, () => new RoleError("request-too-large", "\u8BF7\u6C42\u8FC7\u5927\u3002"), runtime.lifetime.controller.signal);
        let body;
        try {
          body = JSON.parse(text6);
        } catch {
          throw new RoleError("invalid-request", "JSON\u683C\u5F0F\u65E0\u6548\u3002");
        }
        runtime.lifetime.check();
        const { roles, capabilities } = runtime;
        let value;
        switch (body.action) {
          case "capabilities":
            value = await capabilities.list();
            break;
          case "capability-save":
            value = await capabilities.save(body.capability, body.revision);
            break;
          case "list": {
            const rows = await roles.list(body.instanceId);
            const snapshot = await roles.applications.snapshot();
            const instance = snapshot.instances.find((row) => row.id === body.instanceId);
            value = { roles: rows, capabilities: await capabilities.list(instance.appId) };
            break;
          }
          case "read":
            value = await roles.read(body.instanceId, body.roleId);
            break;
          case "adoption-preview":
            value = await roles.previewAdoption(body.instanceId, body.roleId, body.sourceKey);
            break;
          case "adoption-apply":
            value = await roles.applyAdoption(body.instanceId, body.roleId, body.sourceKey, body.fingerprint, body.confirmed);
            break;
          case "ensure":
            value = await roles.ensure(body.instanceId, body.roleId, body.agent);
            break;
          case "retry":
            value = await roles.retry(body.instanceId, body.roleId, body.sessionId, body.revision);
            break;
          case "replace":
            value = await roles.replace(body.instanceId, body.roleId, body.sessionId, body.revision, body.agent);
            break;
          case "open":
            value = await roles.open(body.instanceId, body.roleId, body.sessionId, body.revision);
            break;
          case "history":
            value = await roles.history(body.instanceId, body.roleId, body.sessionId, body.revision, body.historicalId);
            break;
          default:
            throw new RoleError("invalid-action", "\u89D2\u8272\u64CD\u4F5C\u4E0D\u53D7\u652F\u6301\u3002");
        }
        return send(200, value);
      } catch (error) {
        return send(error.status ?? 500, { code: error.code ?? "role-failed", error: error.message ?? "\u89D2\u8272\u64CD\u4F5C\u5931\u8D25\uFF0C\u539F\u7ED1\u5B9A\u4FDD\u7559\u3002" });
      }
    })();
    runtime.requests.add(task);
    try {
      await task;
    } finally {
      runtime.requests.delete(task);
    }
  } });
  ctx2.effect(() => () => {
    closing = true;
    remove();
  }, "worktable role route");
}

// src/layout/legacy-pane-minimum.mjs
function normalizeLegacyPaneMinimums(spec) {
  if (!spec || typeof spec !== "object") return spec;
  const pane2 = (value) => value && typeof value === "object" && value.min === void 0 ? { ...value, min: 200 } : value;
  const result = { ...spec };
  if (result.left) result.left = pane2(result.left);
  for (const key2 of ["leftMore", "top", "main"]) if (Array.isArray(result[key2])) result[key2] = result[key2].map(pane2);
  return result;
}

// src/layout/project-layout.mjs
import { mkdir as mkdir3, realpath as realpath3, open as open3, rename as rename2, unlink as unlink2, lstat as lstat2, stat, readdir, copyFile, readFile as readFile2 } from "node:fs/promises";
import { isAbsolute as isAbsolute7, join as join8 } from "node:path";
import { constants } from "node:fs";
import { randomUUID as randomUUID9 } from "node:crypto";

// src/layout/layout-schema.mjs
var object = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function requireValue(condition) {
  if (!condition) throw new Error("\u5E03\u5C40\u7ED3\u6784\u3001\u8EAB\u4EFD\u3001\u5185\u5BB9\u5F15\u7528\u6216\u5C3A\u5BF8\u65E0\u6548\u3002");
}
function text5(value, empty = false) {
  requireValue(typeof value === "string" && value.length <= 8192 && (empty || value.trim().length > 0) && !value.includes("\0"));
  return value;
}
function number(value) {
  requireValue(typeof value === "number" && Number.isFinite(value) && value >= 0);
  return value;
}
function fields(value, keys) {
  const result = {};
  for (const key2 of keys) if (value[key2] !== void 0) result[key2] = value[key2];
  return result;
}
function content(value) {
  requireValue(object(value));
  if (value.kind === "application") {
    for (const key2 of ["appId", "instanceId", "viewId"]) text5(value[key2]);
    if (value.title !== void 0) text5(value.title, true);
    return fields(value, ["kind", "appId", "instanceId", "viewId", "title"]);
  }
  if (value.kind === "iframe") {
    text5(value.url);
    if (value.title !== void 0) text5(value.title, true);
    return fields(value, ["kind", "url", "title"]);
  }
  if (value.kind === "file") {
    text5(value.path);
    return fields(value, ["kind", "path"]);
  }
  requireValue(value.kind === "builtin" && ["browser", "anim", "explorer", "scm", "tasks", "terminal", "custom", "console"].includes(value.type));
  if (value.url !== void 0) text5(value.url, true);
  return fields(value, ["kind", "type", "url"]);
}
function pane(value, seen) {
  requireValue(object(value));
  text5(value.id);
  text5(value.title, true);
  number(value.min);
  requireValue(!seen.has(value.id));
  seen.add(value.id);
  const result = { id: value.id, title: value.title, min: value.min };
  if (value.content !== void 0) result.content = value.content === null ? null : content(value.content);
  if (value.tabs !== void 0) {
    requireValue(Array.isArray(value.tabs) && value.tabs.length <= 200);
    const tabs = /* @__PURE__ */ new Set();
    result.tabs = value.tabs.map((tab) => {
      requireValue(object(tab));
      text5(tab.id);
      text5(tab.title, true);
      requireValue(!tabs.has(tab.id));
      tabs.add(tab.id);
      return { id: tab.id, title: tab.title, content: content(tab.content) };
    });
  }
  if (value.active !== void 0) {
    requireValue(Number.isSafeInteger(value.active) && value.active >= 0 && (!result.tabs?.length ? value.active === 0 : value.active < result.tabs.length));
    result.active = value.active;
  }
  for (const key2 of ["collapsed", "minimized"]) if (value[key2] !== void 0) {
    requireValue(typeof value[key2] === "boolean");
    result[key2] = value[key2];
  }
  return result;
}
function dimension(value) {
  requireValue(object(value));
  const result = { default: number(value.default), min: number(value.min), max: number(value.max) };
  requireValue(result.min <= result.max);
  return result;
}
function validateLayout(value) {
  requireValue(object(value) && object(value.project) && object(value.spec) && object(value.geometry));
  const project = { id: text5(value.project.id), name: text5(value.project.name, true) }, source = value.spec;
  requireValue(source.id === project.id);
  text5(source.title, true);
  const seen = /* @__PURE__ */ new Set(), row = (panes) => {
    requireValue(Array.isArray(panes) && panes.length <= 100);
    return panes.map((item) => pane(item, seen));
  };
  const spec = { id: project.id, title: source.title, top: source.top == null ? null : row(source.top), main: row(source.main), chatWidth: dimension(source.chatWidth) };
  if (source.left !== void 0) spec.left = source.left === null ? null : pane(source.left, seen);
  if (source.leftMore !== void 0) {
    spec.leftMore = source.leftMore === null ? null : row(source.leftMore);
    requireValue(!spec.leftMore?.length || !!spec.left);
  }
  requireValue(seen.size > 0);
  for (const key2 of ["leftWidth", "topHeight"]) if (source[key2] !== void 0) spec[key2] = dimension(source[key2]);
  if (source.chatSide !== void 0) {
    requireValue(["left", "right"].includes(source.chatSide));
    spec.chatSide = source.chatSide;
  }
  if (source.chatFullHeight !== void 0) {
    requireValue(typeof source.chatFullHeight === "boolean");
    spec.chatFullHeight = source.chatFullHeight;
  }
  if (source.topHeightRatio !== void 0) {
    number(source.topHeightRatio);
    requireValue(source.topHeightRatio > 0 && source.topHeightRatio < 1);
    spec.topHeightRatio = source.topHeightRatio;
  }
  if (source.icon !== void 0) spec.icon = text5(source.icon, true);
  const geometry = { chatW: number(value.geometry.chatW), topH: number(value.geometry.topH), leftW: number(value.geometry.leftW) };
  const rows = { paneWs: spec.main, topWs: spec.top ?? [], leftWs: spec.left ? [spec.left, ...spec.leftMore ?? []] : [] };
  rows.leftHs = rows.leftWs;
  for (const [key2, panes] of Object.entries(rows)) {
    const widths = value.geometry[key2] ?? (key2 === "leftHs" ? {} : void 0);
    requireValue(object(widths));
    const ids = new Set(panes.map((p) => p.id));
    geometry[key2] = {};
    for (const [id4, width] of Object.entries(widths)) {
      requireValue(ids.has(id4));
      Object.defineProperty(geometry[key2], id4, { value: number(width), enumerable: true, writable: true, configurable: true });
    }
  }
  return { project, spec, geometry };
}
function validateDocument(value) {
  requireValue(object(value) && [2, 3].includes(value.version) && Number.isSafeInteger(value.revision) && value.revision > 0);
  text5(value.savedAt);
  requireValue(Number.isFinite(Date.parse(value.savedAt)));
  return { version: value.version, revision: value.revision, savedAt: value.savedAt, ...validateLayout(value) };
}

// src/layout/project-layout.mjs
var MAX_BYTES = 1024 * 1024;
var LayoutError = class extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
var failure2 = (error) => ({ status: error instanceof LayoutError ? error.status : "error", message: error instanceof LayoutError ? error.message : "\u9879\u76EE\u5E03\u5C40\u8BFB\u5199\u5931\u8D25\uFF1B\u539F\u6587\u4EF6\u4FDD\u7559\uFF0C\u8BF7\u91CD\u8BD5\u3002" });
async function projectFolder(folder) {
  if (typeof folder !== "string" || !isAbsolute7(folder)) throw new LayoutError("invalid", "\u8BF7\u9009\u62E9\u7EDD\u5BF9\u8DEF\u5F84\u7684\u9879\u76EE\u76EE\u5F55\u3002");
  folder = await realpath3(folder);
  if (!(await stat(folder)).isDirectory()) throw new LayoutError("invalid", "\u8BF7\u9009\u62E9\u5DF2\u5B58\u5728\u7684\u9879\u76EE\u76EE\u5F55\u3002");
  return folder;
}
async function layoutDirectory(folder, create = false) {
  const dir = join8(folder, ".dsh-worktable");
  if (create) await mkdir3(dir, { recursive: true });
  try {
    const info = await lstat2(dir);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new LayoutError("invalid", "\u5E03\u5C40\u76EE\u5F55\u4E0D\u662F\u9879\u76EE\u5185\u7684\u666E\u901A\u76EE\u5F55\u3002");
  } catch (error) {
    if (error.code === "ENOENT" && !create) return null;
    throw error;
  }
  return dir;
}
async function readJson(file) {
  let handle;
  try {
    const info = await lstat2(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new LayoutError("invalid", "\u5E03\u5C40\u76EE\u6807\u4E0D\u662F\u666E\u901A\u6587\u4EF6\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
    handle = await open3(file, "r");
    const size = (await handle.stat()).size;
    if (size > MAX_BYTES) throw new LayoutError("invalid", "\u5E03\u5C40\u6587\u4EF6\u8FC7\u5927\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
    const raw = Buffer.alloc(MAX_BYTES + 1);
    let offset = 0;
    while (offset < raw.length) {
      const { bytesRead } = await handle.read(raw, offset, raw.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > MAX_BYTES) throw new LayoutError("invalid", "\u5E03\u5C40\u6587\u4EF6\u8FC7\u5927\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
    try {
      return JSON.parse(raw.subarray(0, offset).toString("utf8").replace(/^\uFEFF/, ""));
    } catch {
      throw new LayoutError("invalid", "\u5E03\u5C40\u6587\u4EF6\u635F\u574F\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
    }
  } finally {
    await handle?.close();
  }
}
async function loadMain(folder) {
  if (!await layoutDirectory(folder)) return null;
  let value;
  try {
    value = await readJson(join8(folder, ".dsh-worktable", "layout.json"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (![2, 3].includes(value?.version)) throw new LayoutError("unsupported", "\u5E03\u5C40\u6587\u4EF6\u7248\u672C\u4E0D\u517C\u5BB9\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
  try {
    return validateDocument(value);
  } catch {
    throw new LayoutError("invalid", "\u5E03\u5C40\u6587\u4EF6\u7ED3\u6784\u65E0\u6548\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
  }
}
async function locked(folder, run) {
  const dir = await layoutDirectory(folder, true);
  const lockPath = join8(dir, "layout.lock");
  let lock;
  for (let attempt = 0; !lock; attempt++) {
    try {
      lock = await open3(lockPath, "wx");
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (attempt >= 100) throw new LayoutError("error", "\u5E03\u5C40\u6B63\u7531\u5176\u4ED6\u8FDB\u7A0B\u4FDD\u5B58\u6216\u4FDD\u7559\u4E86\u672A\u5B8C\u6210\u7684\u9501\uFF1B\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
      await new Promise((resolve3) => setTimeout(resolve3, 20));
    }
  }
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, createdAt: (/* @__PURE__ */ new Date()).toISOString() }));
    return await run(dir);
  } finally {
    await lock.close();
    await unlink2(lockPath);
  }
}
var legacyName = (name2) => typeof name2 === "string" && /^layout-(?!backup-)[A-Za-z0-9][A-Za-z0-9._-]{0,255}\.json$/.test(name2);
function legacyDocument(value) {
  if (value?.version !== 1) throw new LayoutError("unsupported", "\u65E7\u5E03\u5C40\u6587\u4EF6\u7248\u672C\u4E0D\u517C\u5BB9\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
  const spec = normalizeLegacyPaneMinimums(value.spec);
  if (!spec || typeof value.projectId !== "string" || value.projectId !== spec.id) throw new LayoutError("invalid", "\u65E7\u5E03\u5C40\u9879\u76EE\u8EAB\u4EFD\u4E0D\u4E00\u81F4\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
  const widths = (panes) => Object.fromEntries((panes ?? []).map((p) => [p.id, p.min]));
  let layout;
  try {
    layout = validateLayout({ project: { id: spec.id, name: spec.title }, spec, geometry: { chatW: spec.chatWidth?.default, topH: spec.topHeight?.default ?? 200, leftW: spec.leftWidth?.default ?? 260, paneWs: widths(spec.main), topWs: widths(spec.top), leftWs: widths(spec.left ? [spec.left, ...spec.leftMore ?? []] : []) } });
  } catch {
    throw new LayoutError("invalid", "\u65E7\u5E03\u5C40\u7ED3\u6784\u65E0\u6548\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
  }
  return { version: 2, revision: 0, savedAt: typeof value.savedAt === "string" && Number.isFinite(Date.parse(value.savedAt)) ? value.savedAt : (/* @__PURE__ */ new Date(0)).toISOString(), ...layout };
}
async function readProjectLayout(folder, { projectId, legacyFile } = {}) {
  try {
    folder = await projectFolder(folder);
    if (legacyFile !== void 0 && !legacyName(legacyFile)) throw new LayoutError("invalid", "\u8BF7\u9009\u62E9\u6709\u6548\u7684\u65E7\u5E03\u5C40\u6587\u4EF6\u3002");
    const document2 = await loadMain(folder);
    if (document2) return { status: "ok", document: document2, folder };
    const dir = await layoutDirectory(folder);
    if (!dir) return { status: "missing", folder };
    const candidates = (await readdir(dir)).filter(legacyName).sort();
    let selected;
    if (legacyFile !== void 0) {
      if (!candidates.includes(legacyFile)) throw new LayoutError("invalid", "\u9009\u62E9\u7684\u65E7\u5E03\u5C40\u6587\u4EF6\u5DF2\u4E0D\u5B58\u5728\u3002");
      selected = legacyFile;
    } else if (projectId !== void 0) {
      if (typeof projectId !== "string") throw new LayoutError("invalid", "\u9879\u76EE\u8EAB\u4EFD\u65E0\u6548\u3002");
      selected = candidates.find((name2) => name2 === "layout-" + projectId + ".json");
      if (!selected && candidates.length) return { status: "ambiguous", folder, candidates, message: "\u76EE\u5F55\u4E2D\u7684\u65E7\u5E03\u5C40\u5C5E\u4E8E\u5176\u4ED6\u767B\u8BB0\uFF0C\u8BF7\u660E\u786E\u9009\u62E9\u6062\u590D\u5BF9\u8C61\u3002" };
    } else if (candidates.length > 1) return { status: "ambiguous", folder, candidates, message: "\u53D1\u73B0\u591A\u4EFD\u65E7\u5E03\u5C40\uFF0C\u8BF7\u660E\u786E\u9009\u62E9\u6062\u590D\u5BF9\u8C61\u3002" };
    else selected = candidates[0];
    if (!selected) return { status: "missing", folder };
    const converted = legacyDocument(await readJson(join8(dir, selected)));
    if (legacyFile === void 0 && projectId !== void 0 && converted.project.id !== projectId) throw new LayoutError("invalid", "\u65E7\u5E03\u5C40\u6587\u4EF6\u4E0E\u5F53\u524D\u9879\u76EE\u8EAB\u4EFD\u4E0D\u4E00\u81F4\u3002");
    return { status: "legacy", folder, legacyFile: selected, document: converted };
  } catch (error) {
    return failure2(error);
  }
}
async function saveProjectLayout(folder, layout, expectedRevision) {
  try {
    try {
      layout = validateLayout(layout);
    } catch {
      throw new LayoutError("invalid", "\u5E03\u5C40\u7ED3\u6784\u3001\u8EAB\u4EFD\u3001\u5185\u5BB9\u5F15\u7528\u6216\u5C3A\u5BF8\u65E0\u6548\u3002");
    }
    if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) throw new LayoutError("invalid", "\u4FDD\u5B58\u9700\u8981\u660E\u786E\u7684\u9884\u671F\u5E03\u5C40\u4FEE\u8BA2\u3002");
    folder = await projectFolder(folder);
    return await locked(folder, async (dir) => {
      const current2 = await loadMain(folder);
      if ((current2?.revision ?? null) !== expectedRevision) throw new LayoutError("conflict", "\u5E03\u5C40\u5DF2\u7ECF\u88AB\u5176\u4ED6\u5199\u5165\u65B9\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u52A0\u8F7D\u540E\u91CD\u8BD5\u3002");
      if (current2 && current2.project.id !== layout.project.id) throw new LayoutError("conflict", "\u9879\u76EE\u76EE\u5F55\u5DF2\u5C5E\u4E8E\u53E6\u4E00\u4E2A\u9879\u76EE\uFF0C\u4E0D\u80FD\u8986\u76D6\u5176\u5E03\u5C40\u3002");
      if (current2?.revision === Number.MAX_SAFE_INTEGER) throw new LayoutError("invalid", "\u5E03\u5C40\u4FEE\u8BA2\u5DF2\u8FBE\u5230\u5B89\u5168\u4E0A\u9650\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
      const document2 = { version: 3, revision: (current2?.revision ?? 0) + 1, savedAt: (/* @__PURE__ */ new Date()).toISOString(), ...layout };
      const bytes = JSON.stringify(document2, null, 2);
      if (Buffer.byteLength(bytes) > MAX_BYTES) throw new LayoutError("invalid", "\u5E03\u5C40\u5185\u5BB9\u8FC7\u5927\u3002");
      if (current2?.version === 2) {
        const backup = join8(dir, "layout-backup-v2-revision-" + current2.revision + ".json");
        try {
          await copyFile(join8(dir, "layout.json"), backup, constants.COPYFILE_EXCL);
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          const info = await lstat2(backup);
          if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES) throw new LayoutError("error", "\u5E03\u5C40\u5347\u7EA7\u5907\u4EFD\u4E0D\u662F\u6709\u6548\u666E\u901A\u6587\u4EF6\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
          const [source, prior] = await Promise.all([readFile2(join8(dir, "layout.json")), readFile2(backup)]);
          if (!source.equals(prior)) throw new LayoutError("error", "\u5E03\u5C40\u5347\u7EA7\u5907\u4EFD\u4E0E\u539F\u6587\u4EF6\u4E0D\u4E00\u81F4\uFF0C\u539F\u6587\u4EF6\u4FDD\u7559\u3002");
        }
      }
      const temp = join8(dir, "layout.tmp-" + randomUUID9());
      let handle;
      try {
        handle = await open3(temp, "wx");
        await handle.writeFile(bytes, "utf8");
        await handle.sync();
        await handle.close();
        handle = null;
        await rename2(temp, join8(dir, "layout.json"));
      } finally {
        await handle?.close();
        await unlink2(temp).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
      }
      return { status: "ok", document: document2, folder };
    });
  } catch (error) {
    return failure2(error);
  }
}

// src/layout/project-layout-host.mjs
function mountProjectLayouts(ctx2) {
  const server = protectWorktableRoutes(ctx2, ctx2.webServer);
  const dispose = server.register({ kind: "exact", path: "/api/worktable/project-layout", handler: async (req, res) => {
    const send = (code, value) => {
      res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    };
    if (req.method !== "POST") return send(405, { status: "invalid", message: "\u5E03\u5C40\u5165\u53E3\u4EC5\u652F\u6301 POST\u3002" });
    if (!String(req.headers?.["content-type"] ?? "").startsWith("application/json")) return send(415, { status: "invalid", message: "\u5E03\u5C40\u64CD\u4F5C\u9700\u8981 JSON \u8BF7\u6C42\u3002" });
    try {
      const text6 = await readRequestText(req, 11e5, () => Object.assign(new Error("\u5E03\u5C40\u8BF7\u6C42\u8FC7\u5927\u3002"), { status: 413 }));
      let body;
      try {
        body = JSON.parse(text6);
      } catch {
        return send(400, { status: "invalid", message: "\u5E03\u5C40\u8BF7\u6C42\u683C\u5F0F\u65E0\u6548\u3002" });
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) return send(400, { status: "invalid", message: "\u5E03\u5C40\u8BF7\u6C42\u683C\u5F0F\u65E0\u6548\u3002" });
      let result;
      if (body.action === "read") result = await readProjectLayout(body.folder, { projectId: body.projectId, legacyFile: body.legacyFile });
      else if (body.action === "save") result = await saveProjectLayout(body.folder, body.layout, body.expectedRevision);
      else return send(400, { status: "invalid", message: "\u5E03\u5C40\u64CD\u4F5C\u4E0D\u53D7\u652F\u6301\u3002" });
      const code = result.status === "conflict" ? 409 : ["invalid", "unsupported"].includes(result.status) ? 400 : result.status === "error" ? 500 : 200;
      return send(code, result);
    } catch (error) {
      return send(error.status ?? 500, { status: "error", message: error.status ? error.message : "\u5E03\u5C40\u64CD\u4F5C\u5931\u8D25\uFF1B\u539F\u6587\u4EF6\u4FDD\u7559\uFF0C\u8BF7\u91CD\u8BD5\u3002" });
    }
  } });
  ctx2.effect(() => dispose, "worktable: authenticated project layout API");
}

// src/index.ts
import { readdirSync, realpathSync as realpathSync2 } from "node:fs";
import { readdir as readdir2, readFile as readFile3 } from "node:fs/promises";
import { dirname as dirname2, resolve as pathResolve, sep } from "node:path";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

// template/dshell.css
var dshell_default = `/* dsh-worktable \u539F\u751F\u76AE\u80A4 \xB7 DSH \u8BBE\u8BA1\u7CFB\u7EDF\u7EC4\u4EF6\u5E93
   \u7528\u6CD5\uFF1A<link rel="stylesheet" href="/api/worktable/template/dshell.css">
   \u6240\u6709\u989C\u8272\u8D70 DSH \u4E3B\u9898\u53D8\u91CF\uFF08--dsw-alias-*\uFF09\uFF0C\u81EA\u52A8\u9002\u914D\u660E\u6697\u4E3B\u9898\u3002 */
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  background: var(--dsw-alias-bg-base, #0b0e14);
  color: var(--dsw-alias-label-primary, #e6e8eb);
  font-family: -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.6;
}
.dshell { display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; min-height: 100%; }
/* \u6587\u5B57\u5C42\u7EA7 */
.dshell-title { margin: 0; font-size: 16px; font-weight: 600; color: var(--dsw-alias-label-primary, #e6e8eb); }
.dshell-sub { margin: 0; font-size: 12px; color: var(--dsw-alias-label-secondary, #9aa4b2); }
.dshell-muted { color: var(--dsw-alias-label-tertiary, #6b7280); font-size: 11.5px; }
/* \u5361\u7247 */
.dshell-card { border: 1px solid var(--dsw-alias-border-l1, #262b36); border-radius: 10px; background: var(--dsw-alias-fill-l1, rgba(255,255,255,.02)); padding: 12px 14px; }
.dshell-card + .dshell-card { margin-top: 10px; }
/* \u6309\u94AE\uFF08\u7EFF\u8272\u4E3B\u6309\u94AE / \u5E7D\u7075\u6309\u94AE / \u5371\u9669\uFF09 */
.dshell-btn { display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 999px; border: 1px solid transparent; background: #3fb950; color: #0b0e14; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.dshell-btn:hover { filter: brightness(1.08); }
.dshell-btnGhost { background: transparent; border-color: var(--dsw-alias-border-l1, #262b36); color: var(--dsw-alias-label-secondary, #9aa4b2); }
.dshell-btnGhost:hover { color: var(--dsw-alias-label-primary, #e6e8eb); border-color: var(--dsw-alias-border-l2, #3a4150); }
.dshell-btnDanger { background: transparent; border-color: #f85149; color: #f85149; }
/* \u72B6\u6001\u5FBD\u6807\uFF08\u5706\u70B9 + \u6587\u5B57\uFF1B\u7EFF=\u5DF2\u5B8C\u6210 \u9EC4=\u5F85\u529E/\u5F85\u53D1\u5E03 \u7070=\u672A\u5F00\u59CB\uFF09 */
.dshell-badge { display: inline-flex; align-items: center; gap: 6px; padding: 2px 10px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1, #262b36); font-size: 11.5px; color: var(--dsw-alias-label-secondary, #9aa4b2); background: var(--dsw-alias-fill-l1, rgba(255,255,255,.03)); }
.dshell-badge::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-label-tertiary, #6b7280); }
.dshell-badgeDone { color: #3fb950; border-color: rgba(63,185,80,.4); }
.dshell-badgeDone::before { background: #3fb950; box-shadow: 0 0 5px #3fb950; }
.dshell-badgeWait { color: #d29922; border-color: rgba(210,153,34,.4); }
.dshell-badgeWait::before { background: #d29922; box-shadow: 0 0 5px #d29922; }
.dshell-dot { display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-tertiary, #6b7280); }
.dshell-dotDone { background: #3fb950; box-shadow: 0 0 5px #3fb950; }
.dshell-dotWait { background: #d29922; box-shadow: 0 0 5px #d29922; }
/* \u6807\u7B7E\u9875 */
.dshell-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1, #262b36); }
.dshell-tab { padding: 7px 12px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #9aa4b2); cursor: pointer; border: none; background: none; font: inherit; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.dshell-tabOn { color: var(--dsw-alias-label-primary, #e6e8eb); border-bottom-color: var(--dsw-alias-state-accent-primary, #4f8ef7); }
/* \u5217\u8868 */
.dshell-list { display: flex; flex-direction: column; gap: 6px; }
.dshell-listItem { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 12px; border: 1px solid var(--dsw-alias-border-l1, #262b36); border-radius: 8px; background: var(--dsw-alias-fill-l1, rgba(255,255,255,.02)); cursor: pointer; }
.dshell-listItem:hover { border-color: var(--dsw-alias-border-l2, #3a4150); background: var(--dsw-alias-fill-l1, rgba(255,255,255,.05)); }
.dshell-listItemTitle { font-size: 12.5px; color: var(--dsw-alias-label-primary, #e6e8eb); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dshell-listItemMeta { flex: none; font-size: 11px; color: var(--dsw-alias-label-tertiary, #6b7280); }
/* \u7F51\u683C / \u7EDF\u8BA1 */
.dshell-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.dshell-stat { padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1, #262b36); border-radius: 10px; background: var(--dsw-alias-fill-l1, rgba(255,255,255,.02)); }
.dshell-statLabel { font-size: 11px; color: var(--dsw-alias-label-secondary, #9aa4b2); }
.dshell-statValue { font-size: 20px; font-weight: 600; color: var(--dsw-alias-label-primary, #e6e8eb); }
.dshell-statDelta { font-size: 11px; color: #3fb950; }
/* \u8FDB\u5EA6\u6761 */
.dshell-progress { height: 6px; border-radius: 3px; background: var(--dsw-alias-fill-l1, rgba(255,255,255,.06)); overflow: hidden; }
.dshell-progressBar { height: 100%; border-radius: 3px; background: #3fb950; }
/* \u8F93\u5165 */
.dshell-input, .dshell-textarea { width: 100%; padding: 7px 10px; border: 1px solid var(--dsw-alias-border-l1, #262b36); border-radius: 8px; background: var(--dsw-alias-fill-l1, rgba(255,255,255,.03)); color: var(--dsw-alias-label-primary, #e6e8eb); font: inherit; font-size: 12.5px; outline: none; }
.dshell-input:focus, .dshell-textarea:focus { border-color: var(--dsw-alias-state-accent-primary, #4f8ef7); }
/* \u8868\u683C */
.dshell-table { width: 100%; border-collapse: collapse; font-size: 12px; }
.dshell-table th, .dshell-table td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1, #262b36); }
.dshell-table th { color: var(--dsw-alias-label-secondary, #9aa4b2); font-weight: 500; }
/* \u952E\u503C\u5BF9 */
.dshell-kv { display: flex; flex-direction: column; gap: 6px; }
.dshell-kvRow { display: flex; justify-content: space-between; gap: 10px; font-size: 12px; }
.dshell-kvKey { color: var(--dsw-alias-label-secondary, #9aa4b2); }
.dshell-kvValue { color: var(--dsw-alias-label-primary, #e6e8eb); text-align: right; }
/* \u5206\u5272\u7EBF */
.dshell-divider { height: 1px; background: var(--dsw-alias-border-l1, #262b36); margin: 6px 0; }
/* \u6EDA\u52A8\u6761 */
::-webkit-scrollbar { width: 10px; height: 10px; }
::-webkit-scrollbar-thumb { background: rgba(255,255,255,.14); border-radius: 5px; }
::-webkit-scrollbar-track { background: transparent; }
`;

// template/dshell.html
var dshell_default2 = '<!doctype html>\n<!-- dsh-worktable \u539F\u751F\u76AE\u80A4\u6A21\u677F\uFF1A\u65B0\u9875\u9762\u4EE5\u6B64\u4E3A\u57FA\u7840\uFF0C\u66FF\u6362\u4E0B\u9762\u793A\u4F8B\u5185\u5BB9\u5373\u53EF\u3002\n     \u6837\u5F0F\u8868\u7531\u63D2\u4EF6\u63D0\u4F9B\uFF08\u968F\u4E3B\u9898\u81EA\u52A8\u9002\u914D\uFF09\uFF0C\u4E0D\u8981\u590D\u5236\u6216\u6539\u5199\u5B83\u3002 -->\n<html lang="zh-CN">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>\u6211\u7684\u7A97\u53E3</title>\n  <link rel="stylesheet" href="/api/worktable/template/dshell.css" />\n</head>\n<body>\n  <div class="dshell">\n    <!-- \u6807\u9898\u533A -->\n    <h1 class="dshell-title">\u7A97\u53E3\u6807\u9898</h1>\n    <p class="dshell-sub">\u4E00\u53E5\u8BDD\u8BF4\u660E\u8FD9\u4E2A\u7A97\u53E3\u505A\u4EC0\u4E48\u3002</p>\n\n    <!-- \u72B6\u6001\u5FBD\u6807\uFF1A\u5DF2\u5B8C\u6210 dshell-badgeDone / \u8FDB\u884C\u4E2D dshell-badgeWait / \u9ED8\u8BA4 -->\n    <div>\n      <span class="dshell-badge dshell-badgeDone">\u5DF2\u5B8C\u6210</span>\n      <span class="dshell-badge dshell-badgeWait">\u8FDB\u884C\u4E2D</span>\n      <span class="dshell-badge">\u672A\u5F00\u59CB</span>\n    </div>\n\n    <!-- \u6807\u7B7E\u9875 -->\n    <div class="dshell-tabs">\n      <button class="dshell-tab dshell-tabOn">\u6982\u89C8</button>\n      <button class="dshell-tab">\u8BE6\u60C5</button>\n      <button class="dshell-tab">\u8BBE\u7F6E</button>\n    </div>\n\n    <!-- \u7EDF\u8BA1\u5361\u7247\u7F51\u683C -->\n    <div class="dshell-grid">\n      <div class="dshell-stat">\n        <div class="dshell-statLabel">\u603B\u6570</div>\n        <div class="dshell-statValue">128</div>\n        <div class="dshell-statDelta">+12.4%</div>\n      </div>\n      <div class="dshell-stat">\n        <div class="dshell-statLabel">\u8FDB\u884C\u4E2D</div>\n        <div class="dshell-statValue">7</div>\n      </div>\n      <div class="dshell-stat">\n        <div class="dshell-statLabel">\u5DF2\u5B8C\u6210</div>\n        <div class="dshell-statValue">121</div>\n      </div>\n    </div>\n\n    <!-- \u5217\u8868 -->\n    <div class="dshell-list">\n      <div class="dshell-listItem">\n        <span class="dshell-listItemTitle">\u6761\u76EE\u4E00\uFF1A\u793A\u4F8B\u5185\u5BB9\u6807\u9898</span>\n        <span class="dshell-listItemMeta">\u6628\u5929</span>\n      </div>\n      <div class="dshell-listItem">\n        <span class="dshell-listItemTitle">\u6761\u76EE\u4E8C\uFF1A\u793A\u4F8B\u5185\u5BB9\u6807\u9898</span>\n        <span class="dshell-badge dshell-badgeDone">\u5DF2\u53D1\u5E03</span>\n      </div>\n    </div>\n\n    <!-- \u5361\u7247 + \u952E\u503C\u5BF9 -->\n    <div class="dshell-card">\n      <h2 class="dshell-sub" style="margin:0 0 8px">\u8BE6\u60C5</h2>\n      <div class="dshell-kv">\n        <div class="dshell-kvRow"><span class="dshell-kvKey">\u5B57\u6BB5 A</span><span class="dshell-kvValue">\u503C A</span></div>\n        <div class="dshell-kvRow"><span class="dshell-kvKey">\u5B57\u6BB5 B</span><span class="dshell-kvValue">\u503C B</span></div>\n      </div>\n      <div class="dshell-divider"></div>\n      <div class="dshell-progress"><div class="dshell-progressBar" style="width:72%"></div></div>\n    </div>\n\n    <!-- \u64CD\u4F5C\u533A -->\n    <div style="display:flex;gap:8px">\n      <button class="dshell-btn">\u4E3B\u8981\u64CD\u4F5C</button>\n      <button class="dshell-btn dshell-btnGhost">\u6B21\u8981\u64CD\u4F5C</button>\n    </div>\n  </div>\n</body>\n</html>\n';

// src/index.ts
function baseDshHome() {
  const env = process.env.DSH_HOME;
  const value = env !== void 0 && env.trim().length > 0 ? env : pathResolve(homedir(), ".dsh");
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) return pathResolve(homedir(), value.slice(2));
  return pathResolve(value);
}
var cachedDshHome = null;
var dshHomeSource = "fallback";
function resolveDshHomeSafe() {
  if (cachedDshHome) return cachedDshHome;
  try {
    const pkg = loadPkg("@deepseek-ai/dsh-home-paths");
    if (pkg && typeof pkg.resolveDshHome === "function") {
      const home = pkg.resolveDshHome(void 0, process.env);
      if (typeof home === "string" && home.trim() !== "") {
        dshHomeSource = "official";
        cachedDshHome = home;
        return cachedDshHome;
      }
    }
  } catch {
  }
  dshHomeSource = "fallback";
  cachedDshHome = baseDshHome();
  return cachedDshHome;
}
var PLUGIN_VERSION = false ? "dev" : "0.10.0-rc.3.16";
var name = "dsh-worktable";
var inject = ["webServer", "sessions", "connection", "connection.authentication"];
var HEALTH_PATH = "/api/worktable/health";
var MAX_ENTRIES = 500;
var FILE_TYPES = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  pdf: "application/pdf",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm"
};
var SITE_PREFIX = "/api/worktable/site";
var TEMPLATE_PREFIX = "/api/worktable/template";
var loadProbeAttempts = 0;
function loadPkg(pkg) {
  const starts = /* @__PURE__ */ new Set();
  try {
    starts.add(dirname2(fileURLToPath(import.meta.url)));
  } catch {
  }
  try {
    starts.add(realpathSync2(dirname2(fileURLToPath(import.meta.url))));
  } catch {
  }
  for (const start of starts) {
    let dir = start;
    while (dir && dir !== pathResolve(dir, "..")) {
      loadProbeAttempts++;
      try {
        const req = createRequire(pathToFileURL(pathResolve(dir, "__wt_probe__.js")).href);
        return req(pkg);
      } catch {
      }
      dir = pathResolve(dir, "..");
    }
  }
  try {
    const profilesDir = pathResolve(baseDshHome(), "profiles");
    for (const profile of readdirSync(profilesDir, { withFileTypes: true })) {
      if (!profile.isDirectory() && !profile.isSymbolicLink()) continue;
      const nm = pathResolve(profilesDir, profile.name, "node_modules");
      loadProbeAttempts++;
      try {
        const req = createRequire(pathToFileURL(pathResolve(nm, "__wt_probe__.js")).href);
        return req(pkg);
      } catch {
      }
    }
  } catch {
  }
  return null;
}
function __wtLoadProbeStats() {
  return { attempts: loadProbeAttempts, homeSource: dshHomeSource };
}
function serverCwd(ctx2, sessionId, clientCwd) {
  if (sessionId) {
    try {
      const headerCwd = ctx2.sessions?.get?.(sessionId)?.header?.cwd;
      if (typeof headerCwd === "string" && headerCwd) return headerCwd;
    } catch {
    }
  }
  if (typeof clientCwd === "string" && clientCwd) return clientCwd;
  return process.cwd();
}
function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}
async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  const text6 = Buffer.concat(chunks).toString("utf8");
  if (!text6) return {};
  try {
    return JSON.parse(text6);
  } catch {
    return {};
  }
}
async function listDirectory(path) {
  const abs = pathResolve(path);
  const dirents = await readdir2(abs, { withFileTypes: true });
  const entries = dirents.map((d) => ({ name: d.name, path: abs + sep + d.name, isDir: d.isDirectory(), hidden: d.name.startsWith(".") })).sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, void 0, { sensitivity: "base" });
  });
  const truncated = entries.length > MAX_ENTRIES;
  return { path: abs, entries: truncated ? entries.slice(0, MAX_ENTRIES) : entries, truncated };
}
function gitExec(args, cwd) {
  return new Promise((resolvePromise, reject3) => {
    execFile("git", args, { cwd, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject3(err);
      else resolvePromise(stdout);
    });
  });
}
async function gitStatus(cwd) {
  try {
    const branchRaw = await gitExec(["rev-parse", "--abbrev-ref", "HEAD"], cwd);
    const porcelain = await gitExec(["status", "--porcelain=v1", "-z"], cwd);
    const entries = porcelain.split("\0").filter((s) => s.length > 2).map((s) => ({ xy: s.slice(0, 2), path: s.slice(3) }));
    return { isRepo: true, branch: branchRaw.trim() || "HEAD", entries };
  } catch {
    return { isRepo: false, branch: void 0, entries: [] };
  }
}
function setupTerminal(webServer, ctx2) {
  if (typeof webServer.registerUpgrade !== "function") return;
  const wsMod = loadPkg("ws");
  const ptyMod = loadPkg("node-pty");
  ctx2.logger?.info?.("[dsh-worktable] term deps: ws=" + (wsMod ? "ok" : "MISSING") + " node-pty=" + (ptyMod ? "ok" : "MISSING"));
  if (!wsMod || !ptyMod) {
    ctx2.logger?.warn("[dsh-worktable] \u7EC8\u7AEF\u8DEF\u7531\u672A\u6CE8\u518C\uFF1Aws/node-pty \u4E0D\u53EF\u7528");
    return;
  }
  const WebSocketServer = wsMod.WebSocketServer ?? wsMod.default?.WebSocketServer;
  if (!WebSocketServer) return;
  const pty = ptyMod.default ?? ptyMod;
  const wss = new WebSocketServer({ noServer: true });
  const terminals = /* @__PURE__ */ new Map();
  let closing = false;
  ctx2.effect(() => () => {
    closing = true;
    for (const release of terminals.values()) release();
    for (const ws of wss.clients) {
      try {
        ws.terminate();
      } catch {
      }
    }
    wss.close();
  }, "dsh-worktable: owned terminal connections");
  const spawnShell = () => process.platform === "win32" ? { cmd: "powershell.exe", args: ["-NoLogo", "-NoProfile"] } : { cmd: process.env.SHELL || "/bin/bash", args: [] };
  const clampDim = (v, fallback) => Math.min(1024, Math.max(2, Number.isFinite(v) ? v : fallback));
  ctx2.effect(() => webServer.registerUpgrade({
    path: "/api/worktable/term",
    handler: (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        if (closing) {
          ws.terminate();
          return;
        }
        const u = new URL(req.url ?? "/", "http://dsh.internal");
        const cwd = serverCwd(ctx2, u.searchParams.get("sessionId") || void 0, u.searchParams.get("cwd") || void 0);
        const cols = clampDim(Number(u.searchParams.get("cols")), 80);
        const rows = clampDim(Number(u.searchParams.get("rows")), 24);
        let term = null;
        try {
          const shell = spawnShell();
          term = pty.spawn(shell.cmd, shell.args, { name: "xterm-256color", cols, rows, cwd, env: process.env });
        } catch (err) {
          try {
            ws.send("\r\n[worktable] \u7EC8\u7AEF\u542F\u52A8\u5931\u8D25\uFF1A" + String(err));
          } catch {
          }
          try {
            ws.close();
          } catch {
          }
          return;
        }
        const data = term.onData((d) => {
          try {
            ws.send(d);
          } catch {
          }
        });
        const exit = term.onExit(() => {
          try {
            ws.close();
          } catch {
          }
        });
        const onMessage = (raw) => {
          const text6 = String(raw);
          try {
            const msg = JSON.parse(text6);
            if (msg && msg.type === "resize" && Number.isFinite(msg.cols) && Number.isFinite(msg.rows)) {
              term.resize(clampDim(msg.cols, cols), clampDim(msg.rows, rows));
              return;
            }
          } catch {
          }
          try {
            term.write(text6);
          } catch {
          }
        };
        const release = () => {
          if (!terminals.delete(ws)) return;
          ws.removeListener("message", onMessage);
          ws.removeListener("close", release);
          try {
            data?.dispose();
          } catch {
          }
          try {
            exit?.dispose();
          } catch {
          }
          try {
            term.kill();
          } catch {
          }
        };
        terminals.set(ws, release);
        ws.on("message", onMessage);
        ws.on("close", release);
      });
    }
  }), "dsh-worktable: terminal upgrade");
}
function hostCapabilities(ctx2) {
  const out = {};
  for (const name2 of ["webServer", "connection", "profileContext", "sessions"]) {
    let present = false;
    try {
      present = ctx2.get?.(name2) !== void 0;
    } catch {
      present = false;
    }
    out[name2] = present;
  }
  return out;
}
function admittedCaller(ctx2, req) {
  try {
    const connection = ctx2.get?.("connection");
    if (!connection?.admit) return false;
    return !("rejection" in connection.admit(req));
  } catch {
    return false;
  }
}
function apply(ctx2) {
  const originalServer = ctx2.webServer;
  const webServer = originalServer ? protectWorktableRoutes(ctx2, originalServer) : null;
  if (!webServer) {
    ctx2.logger?.warn("[dsh-worktable] ctx.webServer \u4E0D\u53EF\u7528\uFF08headless profile\uFF1F\uFF09\uFF0C\u8DF3\u8FC7\u670D\u52A1\u7AEF\u8DEF\u7531");
    return;
  }
  const registerRoute = (route) => ctx2.effect(() => webServer.register(route), "dsh-worktable: HTTP " + route.path);
  registerRoute({
    kind: "exact",
    path: HEALTH_PATH,
    handler: (req, res) => {
      json(res, 200, {
        plugin: "dsh-worktable",
        version: PLUGIN_VERSION,
        ok: true,
        ...admittedCaller(ctx2, req) ? { hostCapabilities: hostCapabilities(ctx2) } : {}
      });
    }
  });
  mountApplications(ctx2);
  mountRoles(ctx2);
  mountTasks(ctx2);
  mountGenerations(ctx2);
  mountProjectLayouts(ctx2);
  registerRoute({
    kind: "exact",
    path: "/api/worktable/file",
    handler: async (req, res) => {
      try {
        const u = new URL(req.url ?? "/", "http://dsh.internal");
        const p = u.searchParams.get("path") || "";
        if (!p) {
          json(res, 400, { error: "missing path" });
          return;
        }
        const abs = pathResolve(p);
        const stat2 = await import("node:fs/promises").then((m) => m.stat(abs));
        if (stat2.size > 20 * 1024 * 1024) {
          json(res, 413, { error: "file too large" });
          return;
        }
        const data = await readFile3(abs);
        const ext = (abs.split(".").pop() || "").toLowerCase();
        const types = {
          html: "text/html; charset=utf-8",
          htm: "text/html; charset=utf-8",
          css: "text/css; charset=utf-8",
          js: "text/javascript; charset=utf-8",
          mjs: "text/javascript; charset=utf-8",
          json: "application/json; charset=utf-8",
          md: "text/markdown; charset=utf-8",
          markdown: "text/markdown; charset=utf-8",
          txt: "text/plain; charset=utf-8",
          log: "text/plain; charset=utf-8",
          pdf: "application/pdf",
          svg: "image/svg+xml",
          png: "image/png",
          jpg: "image/jpeg",
          jpeg: "image/jpeg",
          gif: "image/gif",
          webp: "image/webp",
          bmp: "image/bmp",
          ico: "image/x-icon"
        };
        res.writeHead(200, { "content-type": FILE_TYPES[ext] ?? "application/octet-stream", "cache-control": "no-store" });
        res.end(data);
      } catch (err) {
        json(res, 404, { error: String(err) });
      }
    }
  });
  registerRoute({
    kind: "prefix",
    path: TEMPLATE_PREFIX,
    handler: (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405);
          res.end();
          return;
        }
        const pathname = new URL(req.url ?? "/", "http://dsh.internal").pathname;
        const rel = pathname.slice(TEMPLATE_PREFIX.length);
        if (rel === "/dshell.css") {
          res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
          res.end(dshell_default);
        } else {
          res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
          res.end(dshell_default2);
        }
      } catch (err) {
        res.writeHead(404);
        res.end(String(err));
      }
    }
  });
  registerRoute({
    kind: "prefix",
    path: SITE_PREFIX,
    handler: async (req, res) => {
      try {
        if (req.method !== "GET") {
          res.writeHead(405);
          res.end();
          return;
        }
        const pathname = new URL(req.url ?? "/", "http://dsh.internal").pathname;
        const segs = pathname.slice(SITE_PREFIX.length).split("/").filter(Boolean);
        const rootToken = decodeURIComponent(segs.shift() ?? "");
        const rel = segs.map((s) => {
          try {
            return decodeURIComponent(s);
          } catch {
            return s;
          }
        }).join("/");
        if (!rootToken) {
          json(res, 400, { error: "missing root" });
          return;
        }
        const root = pathResolve(rootToken);
        let abs = pathResolve(root, rel);
        if (abs !== root && !abs.startsWith(root + sep)) {
          json(res, 403, { error: "outside root" });
          return;
        }
        const statMod = await import("node:fs/promises");
        let info = await statMod.stat(abs).catch(() => null);
        if (info && info.isDirectory()) {
          abs = pathResolve(abs, "index.html");
          info = await statMod.stat(abs).catch(() => null);
        }
        if (!info || !info.isFile()) {
          json(res, 404, { error: "not found" });
          return;
        }
        if (info.size > 40 * 1024 * 1024) {
          json(res, 413, { error: "file too large" });
          return;
        }
        const data = await readFile3(abs);
        const ext = (abs.split(".").pop() || "").toLowerCase();
        res.writeHead(200, { "content-type": FILE_TYPES[ext] ?? "application/octet-stream", "cache-control": "no-store" });
        res.end(data);
      } catch (err) {
        json(res, 404, { error: String(err) });
      }
    }
  });
  registerRoute({
    kind: "exact",
    path: "/api/worktable/fs",
    handler: async (req, res) => {
      try {
        const body = await readJsonBody(req);
        const path = typeof body.path === "string" && body.path ? body.path : serverCwd(ctx2, body.sessionId, body.cwd);
        json(res, 200, await listDirectory(path));
      } catch (err) {
        json(res, 500, { path: "", entries: [], truncated: false, error: String(err) });
      }
    }
  });
  registerRoute({
    kind: "exact",
    path: "/api/worktable/workspaces",
    handler: async (_req, res) => {
      try {
        let registry = null;
        try {
          registry = ctx2.workspaceRegistry ?? null;
        } catch {
        }
        if (!registry) {
          try {
            registry = ctx2.get?.("workspaceRegistry") ?? null;
          } catch {
          }
        }
        if (registry && typeof registry.list === "function") {
          const list = registry.list() ?? [];
          const workspaceIds = [];
          const tables = {};
          for (const ws of list) {
            const id4 = String(ws?.id ?? "");
            if (!id4) continue;
            workspaceIds.push(id4);
            tables[id4] = {
              title: typeof ws?.title === "string" ? ws.title : void 0,
              sessionIds: Array.isArray(ws?.sessionIds) ? ws.sessionIds.map(String) : []
            };
          }
          let archived = [];
          try {
            archived = (registry.archivedSessionIds ?? []).map(String);
          } catch {
          }
          json(res, 200, {
            unit: { name: "workspace", version: 2 },
            global: { initialized: true, workspaceIds, archivedSessionIds: archived },
            tables: { workspaces: tables }
          });
          return;
        }
        const file = pathResolve(resolveDshHomeSafe(), "storages", "workspace.json");
        const raw = await readFile3(file, "utf8");
        json(res, 200, JSON.parse(raw.charCodeAt(0) === 65279 ? raw.slice(1) : raw));
      } catch (err) {
        json(res, 404, { error: String(err) });
      }
    }
  });
  registerRoute({
    kind: "exact",
    path: "/api/worktable/write",
    handler: async (req, res) => {
      try {
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end();
          return;
        }
        const body = await readJsonBody(req);
        const p = typeof body.path === "string" ? body.path : "";
        const content2 = typeof body.content === "string" ? body.content : "";
        if (!p) {
          json(res, 400, { error: "missing path" });
          return;
        }
        if (content2.length > 20 * 1024 * 1024) {
          json(res, 413, { error: "content too large" });
          return;
        }
        const abs = pathResolve(p);
        await import("node:fs/promises").then((m) => m.writeFile(abs, content2, "utf8"));
        json(res, 200, { ok: true });
      } catch (err) {
        json(res, 500, { error: String(err) });
      }
    }
  });
  registerRoute({
    kind: "exact",
    path: "/api/worktable/mkdir",
    handler: async (req, res) => {
      try {
        if (req.method !== "POST") {
          res.writeHead(405);
          res.end();
          return;
        }
        const body = await readJsonBody(req);
        const p = typeof body.path === "string" ? body.path.trim() : "";
        if (!p) {
          json(res, 400, { error: "missing path" });
          return;
        }
        const abs = pathResolve(p);
        const fsx = await import("node:fs/promises");
        const parent = dirname2(abs);
        try {
          await fsx.access(parent);
        } catch {
          json(res, 400, { error: "parent not found" });
          return;
        }
        await fsx.mkdir(abs);
        json(res, 200, { ok: true, path: abs });
      } catch (err) {
        json(res, err?.code === "EEXIST" ? 200 : 500, err?.code === "EEXIST" ? { ok: true, exists: true } : { error: String(err) });
      }
    }
  });
  registerRoute({
    kind: "exact",
    path: "/api/worktable/git",
    handler: async (req, res) => {
      const body = await readJsonBody(req);
      const cwd = serverCwd(ctx2, body.sessionId, body.cwd);
      json(res, 200, await gitStatus(cwd));
    }
  });
  setupTerminal(webServer, ctx2);
}
export {
  HEALTH_PATH,
  __wtLoadProbeStats,
  apply,
  inject,
  name
};
