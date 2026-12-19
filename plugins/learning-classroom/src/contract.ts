import type { CanvasEnd, CanvasNodeType, CanvasRelation, CanvasSide } from './canvas.ts'
import type { ExperimentSpec, ExperimentParameter } from './experiment-spec.ts'
import type { ClassroomLayout } from './layout.ts'
import type { PracticeAttempt, PracticeQuestion, PracticeRecord } from './practice.ts'
import type {
  BrowsePositionInput,
  CheckpointRecord,
  MainCheckpointInput,
  ResolvedCheckpointSource,
  SupplementCheckpointInput,
} from './checkpoint.ts'
import type { SupplementItem, SupplementRecord, SupplementReturnPoint, SupplementSource } from './supplement.ts'

/** Wire contract shared by the Host service and the browser panel. */
export interface ClassroomSpaceView {
  id: string
  title: string
  directory: string
  notePath: string
  createdAt: string
  /** Bound teacher Session for this space, or null before it is opened. */
  sessionId: string | null
  /** Absolute space folder used as the teacher Session working directory, or null when it cannot be derived. */
  cwd: string | null
  /** Last opened course file (space-relative), or null before one is opened. */
  lecturePath: string | null
  /** Existing space files explicitly linked into the course (space-relative). */
  linkedLectures: string[]
  /** Pane widths and collapsed zones, saved per learning space. */
  layout: ClassroomLayout
  /**
   * Last known reading position inside the selected course file. It is
   * navigation state, not lecture content; a restored lecture only scrolls when
   * its path still matches, so a renamed file never jumps to a stale offset.
   */
  readingPosition: ReadingPositionView
}

/** Last known scroll offset in one course file. */
export interface ReadingPositionView {
  /** Space-relative lecture path, or null before a readable lecture was open. */
  path: string | null
  scrollTop: number
}

export interface ClassroomVaultView {
  path: string | null
  status: 'unset' | 'ready' | 'unavailable'
  reason: string | null
  hint: string
}

export interface ClassroomView {
  suggestedVaultPath?: string
  vault: ClassroomVaultView
  spaces: ClassroomSpaceView[]
  currentSpaceId: string | null
}

export type ClassroomLectureKind = 'markdown' | 'experiment'

/** How one course entry entered the directory: the `讲义/` tree or an explicit existing-file link. */
export type ClassroomLectureSource = 'lectures' | 'linked'

/** One file derived from the space's `讲义/` folder or an explicit link to an existing space file. */
export interface ClassroomLectureView {
  /** Space-relative path, e.g. `讲义/第一章/01-缩小样本空间.md` or `资料/概率.md`. */
  path: string
  fileName: string
  title: string
  order: number | null
  kind: ClassroomLectureKind
  /** Chapter label derived from the file's folder; '' is the topic root. */
  chapter: string
  source: ClassroomLectureSource
  /** A linked file that no longer exists (or cannot be reached) on disk. */
  missing: boolean
}

export interface LectureListView {
  spaceId: string
  lectures: ClassroomLectureView[]
  /** Previously opened lecture that still exists on disk. */
  selectedPath: string | null
  /** Previously opened lecture that no longer exists; the UI must offer a next step. */
  missingSelection: string | null
  /** `讲义/` itself is gone (deleted outside the plugin). */
  folderMissing: boolean
}

/** One existing file inside the space folder that can be linked into the course. */
export interface LectureCandidateView {
  /** Space-relative path, e.g. `资料/概率.md`. */
  path: string
  fileName: string
  title: string
  /** Folder shown as the chapter when the file is linked; '' is the space root. */
  chapter: string
}

export interface LectureCandidatesView {
  spaceId: string
  files: LectureCandidateView[]
  /** More files exist than the picker shows; the reader can link by path if needed. */
  truncated: boolean
}

/** The learner's topic goal, stored as a Markdown knowledge file (not plugin state). */
export interface TopicView {
  spaceId: string
  /** Space-relative path of the goal file, e.g. `学习目标.md`. */
  path: string
  title: string
  /** Raw goal text; '' before the learner writes one. */
  goal: string
  /** SHA-256 of the goal text read from disk, or null when the file is missing. */
  version: string | null
  updatedAt: string | null
  /** The goal file itself is gone (deleted or renamed outside the plugin). */
  fileMissing: boolean
}

/**
 * The learner's explicit end-of-session summary and next step, stored as one
 * readable Markdown knowledge file. The plugin never derives mastery or a
 * review schedule from it.
 */
export interface SummaryView {
  spaceId: string
  /** Space-relative path of the summary file, e.g. `学习小结.md`. */
  path: string
  /** `本次小结` section text; '' before the learner writes one. */
  summary: string
  /** `下一步` section text; '' when the learner only wrote a summary. */
  nextStep: string
  /**
   * Markdown outside the two plugin-owned sections (for example a section the
   * learner appended in Obsidian). The Host re-emits it verbatim on the next
   * save, so it is never silently discarded.
   */
  extra: string
  /** SHA-256 of the file bytes read from disk, or null when the file is missing. */
  version: string | null
  updatedAt: string | null
  /** The summary file itself is gone (deleted or renamed outside the plugin). */
  fileMissing: boolean
}

export interface LectureReadView {
  spaceId: string
  path: string
  fileName: string
  title: string
  kind: ClassroomLectureKind
  /** Markdown body; null for experiments, whose declarative spec is carried in `experiment`. */
  content: string | null
  /** Declarative experiment spec; rendered only by the fixed trusted iframe runtime. */
  experiment: ExperimentSpec | null
  /** Why an experiment file cannot be rendered (legacy arbitrary HTML or malformed spec). */
  experimentError: string | null
  /** Sources declared by a generated experiment. Empty for hand-written files. */
  sources: string[]
  /** Parameters declared by a generated experiment. Empty for Markdown or undeclared files. */
  parameters: ExperimentParameter[]
  /**
   * Content version of the body the Host actually read (SHA-256), used to freeze
   * what a question was asked about. Null for experiments, whose declarative
   * spec is not treated as lecture body.
   */
  version: string | null
}

/** One successfully persisted teacher-authored file. */
export interface GeneratedContentView {
  spaceId: string
  /** Space-relative path, e.g. `讲义/第一章/02-条件概率.md`. */
  path: string
  fileName: string
  title: string
  /** Teacher writes are either a Markdown lecture or an HTML experiment. */
  kind: 'lecture' | 'experiment'
  size: number
  /** SHA-256 of the exact bytes written. */
  version: string
  sources: string[]
  parameters: ExperimentParameter[]
}

/** Commands that return the whole classroom view (navigation/identity state). */
export type ClassroomViewCommand =
  | { action: 'vault-choose'; path: string }
  | { action: 'space-create'; title: string; goal?: string; vaultPath?: string }
  | { action: 'space-open'; spaceId: string }
  | { action: 'session-open'; spaceId: string; sessionId: string }
  | { action: 'layout-save'; spaceId: string; layout: ClassroomLayout }

export type ClassroomCommand =
  | ClassroomViewCommand
  | { action: 'lecture-list'; spaceId: string }
  | { action: 'lecture-read'; preview?: boolean; spaceId: string; path: string }
  | { action: 'lecture-candidates'; spaceId: string }
  | { action: 'lecture-link'; spaceId: string; path: string }
  | { action: 'lecture-unlink'; spaceId: string; path: string }
  | { action: 'lesson-start'; spaceId: string; lessonId: string; requestId: string; version: number; previous: string | null }
  | { action: 'lesson-stop'; spaceId: string; lessonId: string; requestId: string; version: number; lessonRequestId: string }
  | { action: 'lesson-complete'; spaceId: string; lessonId: string; requestId: string; version: number; previous: string | null }
  | { action: 'lesson-skip'; spaceId: string; lessonId: string; requestId: string; version: number; previous: string | null }
  | { action: 'lesson-pause'; spaceId: string; lessonId: string; requestId: string; version: number; stage: string; feedback?: string; todos?: string[] }
  | { action: 'lesson-resume'; spaceId: string; requestId: string; version: number }
  | { action: 'plan-relink'; spaceId: string; requestId: string; version: number; lessonId: string; path: string }
  | import('./course-plan.ts').Revision
  | { action: 'plan-read'; spaceId: string }
  | { action: 'plan-start'; spaceId: string; previous: string | null }
  | { action: 'topic-read'; spaceId: string }
  | { action: 'topic-save'; spaceId: string; goal: string; version: string | null }
  | { action: 'summary-read'; spaceId: string }
  | { action: 'summary-save'; spaceId: string; summary: string; nextStep: string; version: string | null }
  | { action: 'position-save'; spaceId: string; path: string; scrollTop: number }
  | { action: 'note-select'; spaceId: string; path: string }
  | { action: 'canvas-read'; spaceId: string }
  | { action: 'practice-read'; spaceId: string }
  | {
    action: 'practice-submit'
    spaceId: string
    requestId: string
    lessonId: string
    questionId: string
    contentVersion: string
    answer: string
    sourceExcerpt?: string | null
    simulateFeedbackFailure?: boolean
    question?: PracticeQuestion
  }
  | {
    action: 'practice-feedback-retry'
    spaceId: string
    requestId: string
    question?: PracticeQuestion
  }
  | {
    action: 'practice-flag'
    spaceId: string
    requestId: string
    flaggedForReview?: boolean
    stillHasDoubt?: boolean
    doubtNote?: string | null
  }
  | { action: 'practice-view'; spaceId: string; lessonId: string }
  | { action: 'practice-complete'; spaceId: string; lessonId: string }
  | { action: 'supplement-list'; spaceId: string }
  | {
    action: 'supplement-bookmark'
    spaceId: string
    id?: string
    title: string
    question: string
    source: SupplementSource
    returnPoint: SupplementReturnPoint | null
  }
  | { action: 'supplement-session-bind'; spaceId: string; supplementId: string; sessionId: string }
  | { action: 'supplement-resolve'; spaceId: string; supplementId: string }
  | { action: 'supplement-reopen'; spaceId: string; supplementId: string }
  | { action: 'supplement-lecture-list'; spaceId: string; supplementId: string }
  | { action: 'supplement-lecture-read'; spaceId: string; supplementId: string; path: string }
  | {
    action: 'supplement-practice-submit'
    spaceId: string
    supplementId: string
    requestId: string
    lessonId: string
    contentVersion: string
    answer: string
    questionId?: string
    question?: PracticeQuestion
    sourceExcerpt?: string | null
  }
  | { action: 'supplement-practice-view'; spaceId: string; supplementId: string; lessonId: string }
  | { action: 'supplement-practice-complete'; spaceId: string; supplementId: string; lessonId: string }
  | { action: 'checkpoint-read'; spaceId: string }
  | { action: 'checkpoint-save-main'; spaceId: string; checkpoint: MainCheckpointInput }
  | { action: 'checkpoint-save-browse'; spaceId: string; browse: BrowsePositionInput }
  | { action: 'checkpoint-save-supplement'; spaceId: string; activeSupplementId: string | null; checkpoint?: SupplementCheckpointInput | null }
  | { action: 'checkpoint-relink'; spaceId: string; target: 'main' | 'supplement'; supplementId?: string; newPath: string }
  | LinkResolveCommand

export interface CheckpointReadView {
  record: CheckpointRecord
  mainSource: ResolvedCheckpointSource | null
}

export interface LessonAdvanceView {
  plan: import('./course-plan.ts').Draft
  nextLessonId: string | null
  completed: boolean
  finished: boolean
  alreadyCompleted: boolean
}

export type PracticeSubmitCommand = Extract<ClassroomCommand, { action: 'practice-submit' }>
export type PracticeFeedbackRetryCommand = Extract<ClassroomCommand, { action: 'practice-feedback-retry' }>
export type PracticeFlagCommand = Extract<ClassroomCommand, { action: 'practice-flag' }>
export type SupplementBookmarkCommand = Extract<ClassroomCommand, { action: 'supplement-bookmark' }>
export type SupplementPracticeSubmitCommand = Extract<ClassroomCommand, { action: 'supplement-practice-submit' }>
export type { SupplementItem, SupplementRecord, SupplementReturnPoint, SupplementSource }

export interface PracticeAttemptResultView {
  attempt: PracticeAttempt
  record: PracticeRecord
  deduplicated: boolean
}

export type LayoutSaveCommand = Extract<ClassroomCommand, { action: 'layout-save' }>
export type TopicSaveCommand = Extract<ClassroomCommand, { action: 'topic-save' }>
export type SummarySaveCommand = Extract<ClassroomCommand, { action: 'summary-save' }>
export type PositionSaveCommand = Extract<ClassroomCommand, { action: 'position-save' }>
export type NoteSelectCommand = Extract<ClassroomCommand, { action: 'note-select' }>

/** One Markdown note, addressed relative to its learning-space folder. */
export interface NoteSummaryView {
  path: string
  name: string
}

export interface NoteListView {
  notes: NoteSummaryView[]
  defaultPath: string
}

export interface NoteDocumentView {
  path: string
  content: string
  version: string
  updatedAt: string
}

export interface NoteSaveView {
  path: string
  version: string
  savedAt: string
}

export type NoteCommand =
  | { action: 'note-list'; spaceId: string }
  | { action: 'note-read'; spaceId: string; path: string }
  | {
    action: 'note-save'
    spaceId: string
    path: string
    content: string
    /** Version read from the file; the save is refused if the file moved on. */
    version: string
    /** Explicit learner choice to keep their content over an external edit. */
    overwrite?: boolean
  }

export type NoteSaveCommand = Extract<NoteCommand, { action: 'note-save' }>

/** How a wikilink target resolves inside the knowledge vault. */
export type LinkResolveStatus = 'ok' | 'missing' | 'ambiguous' | 'outside' | 'unsupported'

/** What the resolved file means to the classroom: a note, a course file, or just a vault file. */
export type LinkTargetKind = 'note' | 'lecture' | 'file'

/**
 * One wikilink resolved against the real vault. `link` is only set for `ok`:
 * it is the unambiguous Vault-relative link the reader can insert or follow.
 * Missing, ambiguous and out-of-vault targets stay explicit results instead of
 * being guessed at.
 */
export interface LinkResolveView {
  spaceId: string
  /** The target as typed, echoed for display. */
  target: string
  status: LinkResolveStatus
  /** Vault-relative path of the real file, or null when unresolved. */
  file: string | null
  /** Space-relative path when the target lives inside the current learning space. */
  spacePath: string | null
  kind: LinkTargetKind
  heading: string | null
  blockId: string | null
  /** Canonical `[[Vault/relative/path#标题|别名]]`, null unless `status === 'ok'`. */
  link: string | null
  /** Vault-relative candidates when a bare name matches several files. */
  candidates: string[]
  /** Actionable explanation for every non-ok result. */
  message: string | null
}

export type LinkResolveCommand = {
  action: 'link-resolve'
  spaceId: string
  /** Obsidian-style target: `文件`, `文件#标题`, `文件#^块id`, optionally `|别名`. */
  target: string
  /** Space-relative note path that a `[[#标题]]` same-file link refers to. */
  fromPath?: string
}

export type CanvasTargetKind = 'lecture' | 'note'
export type CanvasTargetStatus = 'ok' | 'missing' | 'missing-fragment' | 'outside' | 'unsupported'

/** How one canvas file node resolves inside the knowledge vault. */
export interface CanvasTargetView {
  /** Space-relative path used by classroom commands, e.g. `讲义/第一章/01.md`. */
  path: string | null
  /** Vault-relative path shown to the reader, e.g. `概率论/讲义/第一章/01.md`. */
  vaultPath: string | null
  kind: CanvasTargetKind | null
  status: CanvasTargetStatus
  /** Real heading requested by `文件.md#标题`; null when absent or unverified. */
  heading: string | null
  /** Real block id requested by `文件.md#^块id`; null when absent or unverified. */
  blockId: string | null
  /** Actionable explanation when the target cannot be opened. */
  message: string | null
}

export interface CanvasNodeView {
  id: string
  type: CanvasNodeType
  x: number
  y: number
  width: number
  height: number
  color: string | null
  text: string | null
  file: string | null
  /** Standard JSON Canvas file-node anchor (`#标题` / `#^块id`), or null. */
  subpath: string | null
  url: string | null
  label: string | null
  /** Only file nodes carry an open target; it is null when they cannot. */
  target: CanvasTargetView | null
}

export interface CanvasEdgeView {
  id: string
  fromNode: string
  toNode: string
  label: string | null
  relation: CanvasRelation
  /** JSON Canvas end markers; fromEnd defaults to none, toEnd defaults to arrow. */
  fromEnd: CanvasEnd
  toEnd: CanvasEnd
  fromSide: CanvasSide | null
  toSide: CanvasSide | null
  /** A relation from a concept to itself; rendered explicitly, never guessed at. */
  selfLoop: boolean
}

export interface CanvasReadView {
  spaceId: string
  /** Vault-relative canvas path, e.g. `概率论/脉络.canvas`. */
  path: string
  fileName: string
  width: number
  height: number
  nodes: CanvasNodeView[]
  edges: CanvasEdgeView[]
}
