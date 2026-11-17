/**
 * 中枢统一错误类型。code 是对外契约（HTTP 错误体与前端提示共用），保持稳定：
 * - 400 BadRequest       请求形状不对（缺字段、非法 JSON）
 * - 403 ReadOnlyViolation 只读尝试上出现实施类动作
 * - 404 NotFound         未知任务/尝试
 * - 409 Conflict         任务状态不允许该操作
 * - 422 Validation       输入值不合法（路径不存在、工作区不是目录、实施类意图等）
 * - 500 Internal         持久化或内部失败
 * - 503 Unavailable      宿主端口/数据目录未就绪
 */
export class HubError extends Error {
  constructor(code, message, { status = 500, details } = {}) {
    super(message)
    this.name = 'HubError'
    this.code = code
    this.status = status
    if (details !== undefined) this.details = details
  }
}

export class BadRequestError extends HubError {
  constructor(code, message, options = {}) {
    super(code, message, { ...options, status: 400 })
  }
}

export class ReadOnlyViolationError extends HubError {
  constructor(message, options = {}) {
    super('read-only-violation', message, { ...options, status: 403 })
  }
}

export class NotFoundError extends HubError {
  constructor(code, message, options = {}) {
    super(code, message, { ...options, status: 404 })
  }
}

export class ConflictError extends HubError {
  constructor(code, message, options = {}) {
    super(code, message, { ...options, status: 409 })
  }
}

export class ValidationError extends HubError {
  constructor(code, message, options = {}) {
    super(code, message, { ...options, status: 422 })
  }
}

export class UnavailableError extends HubError {
  constructor(message, options = {}) {
    super('hub-unavailable', message, { ...options, status: 503 })
  }
}
