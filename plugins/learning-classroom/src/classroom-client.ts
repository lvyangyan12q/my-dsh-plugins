import type { CoursePlan, Draft, Revision } from './course-plan.ts'
import type { PracticeRecord } from './practice.ts'
import type {
  BrowsePositionInput,
  MainCheckpointInput,
  SupplementCheckpointInput,
} from './checkpoint.ts'
import type {
  CanvasReadView,
  CheckpointReadView,
  ClassroomCommand,
  ClassroomSpaceView,
  ClassroomView,
  ClassroomViewCommand,
  LayoutSaveCommand,
  LectureCandidatesView,
  LectureListView,
  LectureReadView,
  LessonAdvanceView,
  LinkResolveCommand,
  LinkResolveView,
  NoteCommand,
  NoteDocumentView,
  NoteListView,
  NoteSaveCommand,
  NoteSaveView,
  NoteSelectCommand,
  PositionSaveCommand,
  PracticeAttemptResultView,
  PracticeFeedbackRetryCommand,
  PracticeFlagCommand,
  PracticeSubmitCommand,
  SummarySaveCommand,
  SummaryView,
  SupplementBookmarkCommand,
  SupplementItem,
  SupplementPracticeSubmitCommand,
  SupplementRecord,
  TopicSaveCommand,
  TopicView,
} from './contract.ts'

export const classroomEndpoint = '/api/learning-classroom'

/** Business error crossing the classroom HTTP boundary, with its machine code. */
export class ClassroomClientError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message)
    this.name = 'ClassroomClientError'
  }
}

/** Read the business code from any thrown value, without requiring our class. */
export function classroomErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

export interface ClassroomClient {
  load(signal?: AbortSignal): Promise<ClassroomView>
  command(input: ClassroomViewCommand, signal?: AbortSignal): Promise<ClassroomView>
  listLectures(spaceId: string, signal?: AbortSignal): Promise<LectureListView>
  previewLecture?(spaceId: string, path: string, signal?: AbortSignal): Promise<LectureReadView>
  readLecture(spaceId: string, path: string, signal?: AbortSignal): Promise<LectureReadView>
  /**
   * Topic goal and existing-file association. Optional so an injected/older
   * client can omit them; the panel then hides those affordances instead of
   * pretending they work.
   */
  startLesson?(input: Extract<ClassroomCommand, { action: 'lesson-start' }>, signal?: AbortSignal): Promise<CoursePlan>
  stopLesson?(input: Extract<ClassroomCommand, { action: 'lesson-stop' }>, signal?: AbortSignal): Promise<CoursePlan>
  completeLesson?(input: Extract<ClassroomCommand, { action: 'lesson-complete' }>, signal?: AbortSignal): Promise<LessonAdvanceView>
  skipLesson?(input: Extract<ClassroomCommand, { action: 'lesson-skip' }>, signal?: AbortSignal): Promise<LessonAdvanceView>
  pauseLesson?(input: Extract<ClassroomCommand, { action: 'lesson-pause' }>, signal?: AbortSignal): Promise<CoursePlan>
  resumeLesson?(input: Extract<ClassroomCommand, { action: 'lesson-resume' }>, signal?: AbortSignal): Promise<CoursePlan>
  relinkPlan?(input: Extract<ClassroomCommand, { action: 'plan-relink' }>): Promise<CoursePlan>
  revisePlan?(input: Revision): Promise<Draft>
  readPlan?(spaceId: string, signal?: AbortSignal): Promise<CoursePlan | null>
  startPlan?(spaceId: string, previous: string | null, signal?: AbortSignal): Promise<CoursePlan>
  readTopic?(spaceId: string, signal?: AbortSignal): Promise<TopicView>
  saveTopicGoal?(input: TopicSaveCommand, signal?: AbortSignal): Promise<TopicView>
  /**
   * Explicit learning summary and next step. Optional so an older injected
   * client simply hides the continuity card instead of pretending it saved.
   */
  readSummary?(spaceId: string, signal?: AbortSignal): Promise<SummaryView>
  saveSummary?(input: SummarySaveCommand, signal?: AbortSignal): Promise<SummaryView>
  /** Persist the last reading offset for one course file (navigation state only). */
  saveReadingPosition?(input: PositionSaveCommand, signal?: AbortSignal): Promise<ClassroomSpaceView>
  /** Remember the note file the learner opened last (navigation state only). */
  selectNote?(input: NoteSelectCommand, signal?: AbortSignal): Promise<ClassroomSpaceView>
  listLectureCandidates?(spaceId: string, signal?: AbortSignal): Promise<LectureCandidatesView>
  linkLecture?(spaceId: string, path: string, signal?: AbortSignal): Promise<LectureListView>
  unlinkLecture?(spaceId: string, path: string, signal?: AbortSignal): Promise<LectureListView>
  listNotes(spaceId: string, signal?: AbortSignal): Promise<NoteListView>
  readNote(spaceId: string, path: string, signal?: AbortSignal): Promise<NoteDocumentView>
  saveNote(input: NoteSaveCommand, signal?: AbortSignal): Promise<NoteSaveView>
  readCanvas(spaceId: string, signal?: AbortSignal): Promise<CanvasReadView>
  saveLayout(input: LayoutSaveCommand, signal?: AbortSignal): Promise<ClassroomView>
  /** Resolve an Obsidian-style wikilink; optional so an older client hides the affordance. */
  resolveLink?(input: LinkResolveCommand, signal?: AbortSignal): Promise<LinkResolveView>
  /** Practice attempts and comprehension feedback; optional for older injected clients. */
  readPractice?(spaceId: string, signal?: AbortSignal): Promise<PracticeRecord>
  submitPractice?(input: PracticeSubmitCommand, signal?: AbortSignal): Promise<PracticeAttemptResultView>
  retryPracticeFeedback?(input: PracticeFeedbackRetryCommand, signal?: AbortSignal): Promise<PracticeAttemptResultView>
  flagPracticeAttempt?(input: PracticeFlagCommand, signal?: AbortSignal): Promise<PracticeAttemptResultView>
  markPracticeViewed?(spaceId: string, lessonId: string, signal?: AbortSignal): Promise<PracticeRecord>
  markPracticeCompleted?(spaceId: string, lessonId: string, signal?: AbortSignal): Promise<PracticeRecord>
  /** Independent supplement classrooms; optional for older injected clients. */
  listSupplements?(spaceId: string, signal?: AbortSignal): Promise<SupplementRecord>
  bookmarkSupplement?(input: SupplementBookmarkCommand, signal?: AbortSignal): Promise<SupplementItem>
  bindSupplementSession?(spaceId: string, supplementId: string, sessionId: string, signal?: AbortSignal): Promise<SupplementItem>
  resolveSupplement?(spaceId: string, supplementId: string, signal?: AbortSignal): Promise<SupplementItem>
  reopenSupplement?(spaceId: string, supplementId: string, signal?: AbortSignal): Promise<SupplementItem>
  listSupplementLectures?(spaceId: string, supplementId: string, signal?: AbortSignal): Promise<LectureListView>
  readSupplementLecture?(spaceId: string, supplementId: string, path: string, signal?: AbortSignal): Promise<LectureReadView>
  submitSupplementPractice?(input: SupplementPracticeSubmitCommand, signal?: AbortSignal): Promise<SupplementItem>
  markSupplementPracticeViewed?(spaceId: string, supplementId: string, lessonId: string, signal?: AbortSignal): Promise<SupplementItem>
  markSupplementPracticeCompleted?(spaceId: string, supplementId: string, lessonId: string, signal?: AbortSignal): Promise<SupplementItem>
  /** Independent per-space resume checkpoints; optional for older injected clients. */
  readCheckpoint?(spaceId: string, signal?: AbortSignal): Promise<CheckpointReadView>
  saveMainCheckpoint?(spaceId: string, checkpoint: MainCheckpointInput, signal?: AbortSignal): Promise<CheckpointReadView>
  saveBrowsePosition?(spaceId: string, browse: BrowsePositionInput, signal?: AbortSignal): Promise<CheckpointReadView>
  saveSupplementCheckpoint?(spaceId: string, activeSupplementId: string | null, checkpoint?: SupplementCheckpointInput | null, signal?: AbortSignal): Promise<CheckpointReadView>
  relinkCheckpoint?(spaceId: string, target: 'main' | 'supplement', newPath: string, supplementId?: string, signal?: AbortSignal): Promise<CheckpointReadView>
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

async function payload<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => undefined) as { error?: string; code?: string } | undefined
  if (!response.ok) {
    throw new ClassroomClientError(
      body?.code ?? 'request-failed',
      body?.error ?? `学习课堂请求失败（HTTP ${response.status}）`,
      response.status,
    )
  }
  return body as T
}

/** Browser boundary for the single classroom HTTP entry. */
export function createClassroomClient(fetchImpl: FetchLike = (input, init) => fetch(input, init)): ClassroomClient {
  const post = async <T>(input: ClassroomCommand | NoteCommand, signal?: AbortSignal): Promise<T> => payload<T>(await fetchImpl(classroomEndpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
    signal,
  }))

  return {
    load: async signal => payload<ClassroomView>(await fetchImpl(classroomEndpoint, { method: 'GET', credentials: 'same-origin', signal })),
    command: (input, signal) => post<ClassroomView>(input, signal),
    listLectures: (spaceId, signal) => post<LectureListView>({ action: 'lecture-list', spaceId }, signal),
    previewLecture: (spaceId, path, signal) => post<LectureReadView>({ action: 'lecture-read', spaceId, path, preview: true }, signal),
    readLecture: (spaceId, path, signal) => post<LectureReadView>({ action: 'lecture-read', spaceId, path }, signal),
    startLesson: (input, signal) => post<CoursePlan>(input, signal),
    stopLesson: (input, signal) => post<CoursePlan>(input, signal),
    completeLesson: (input, signal) => post<LessonAdvanceView>(input, signal),
    skipLesson: (input, signal) => post<LessonAdvanceView>(input, signal),
    pauseLesson: (input, signal) => post<CoursePlan>(input, signal),
    resumeLesson: (input, signal) => post<CoursePlan>(input, signal),
    relinkPlan: input => post<CoursePlan>(input),
    revisePlan: input => post<Draft>(input),
    readPlan: (spaceId, signal) => post<CoursePlan | null>({ action: 'plan-read', spaceId }, signal),
    startPlan: (spaceId, previous, signal) => post<CoursePlan>({ action: 'plan-start', spaceId, previous }, signal),
    readTopic: (spaceId, signal) => post<TopicView>({ action: 'topic-read', spaceId }, signal),
    saveTopicGoal: (input, signal) => post<TopicView>(input, signal),
    readSummary: (spaceId, signal) => post<SummaryView>({ action: 'summary-read', spaceId }, signal),
    saveSummary: (input, signal) => post<SummaryView>(input, signal),
    saveReadingPosition: (input, signal) => post<ClassroomSpaceView>(input, signal),
    selectNote: (input, signal) => post<ClassroomSpaceView>(input, signal),
    listLectureCandidates: (spaceId, signal) => post<LectureCandidatesView>({ action: 'lecture-candidates', spaceId }, signal),
    linkLecture: (spaceId, path, signal) => post<LectureListView>({ action: 'lecture-link', spaceId, path }, signal),
    unlinkLecture: (spaceId, path, signal) => post<LectureListView>({ action: 'lecture-unlink', spaceId, path }, signal),
    listNotes: (spaceId, signal) => post<NoteListView>({ action: 'note-list', spaceId }, signal),
    readNote: (spaceId, path, signal) => post<NoteDocumentView>({ action: 'note-read', spaceId, path }, signal),
    saveNote: (input, signal) => post<NoteSaveView>(input, signal),
    readCanvas: (spaceId, signal) => post<CanvasReadView>({ action: 'canvas-read', spaceId }, signal),
    saveLayout: (input, signal) => post<ClassroomView>(input, signal),
    resolveLink: (input, signal) => post<LinkResolveView>(input, signal),
    readPractice: (spaceId, signal) => post<PracticeRecord>({ action: 'practice-read', spaceId }, signal),
    submitPractice: (input, signal) => post<PracticeAttemptResultView>(input, signal),
    retryPracticeFeedback: (input, signal) => post<PracticeAttemptResultView>(input, signal),
    flagPracticeAttempt: (input, signal) => post<PracticeAttemptResultView>(input, signal),
    markPracticeViewed: (spaceId, lessonId, signal) => post<PracticeRecord>({ action: 'practice-view', spaceId, lessonId }, signal),
    markPracticeCompleted: (spaceId, lessonId, signal) => post<PracticeRecord>({ action: 'practice-complete', spaceId, lessonId }, signal),
    listSupplements: (spaceId, signal) => post<SupplementRecord>({ action: 'supplement-list', spaceId }, signal),
    bookmarkSupplement: (input, signal) => post<SupplementItem>(input, signal),
    bindSupplementSession: (spaceId, supplementId, sessionId, signal) => post<SupplementItem>({ action: 'supplement-session-bind', spaceId, supplementId, sessionId }, signal),
    resolveSupplement: (spaceId, supplementId, signal) => post<SupplementItem>({ action: 'supplement-resolve', spaceId, supplementId }, signal),
    reopenSupplement: (spaceId, supplementId, signal) => post<SupplementItem>({ action: 'supplement-reopen', spaceId, supplementId }, signal),
    listSupplementLectures: (spaceId, supplementId, signal) => post<LectureListView>({ action: 'supplement-lecture-list', spaceId, supplementId }, signal),
    readSupplementLecture: (spaceId, supplementId, path, signal) => post<LectureReadView>({ action: 'supplement-lecture-read', spaceId, supplementId, path }, signal),
    submitSupplementPractice: (input, signal) => post<SupplementItem>(input, signal),
    markSupplementPracticeViewed: (spaceId, supplementId, lessonId, signal) => post<SupplementItem>({ action: 'supplement-practice-view', spaceId, supplementId, lessonId }, signal),
    markSupplementPracticeCompleted: (spaceId, supplementId, lessonId, signal) => post<SupplementItem>({ action: 'supplement-practice-complete', spaceId, supplementId, lessonId }, signal),
    readCheckpoint: (spaceId, signal) => post<CheckpointReadView>({ action: 'checkpoint-read', spaceId }, signal),
    saveMainCheckpoint: (spaceId, checkpoint, signal) => post<CheckpointReadView>({ action: 'checkpoint-save-main', spaceId, checkpoint }, signal),
    saveBrowsePosition: (spaceId, browse, signal) => post<CheckpointReadView>({ action: 'checkpoint-save-browse', spaceId, browse }, signal),
    saveSupplementCheckpoint: (spaceId, activeSupplementId, checkpoint, signal) => post<CheckpointReadView>({ action: 'checkpoint-save-supplement', spaceId, activeSupplementId, checkpoint }, signal),
    relinkCheckpoint: (spaceId, target, newPath, supplementId, signal) => post<CheckpointReadView>({ action: 'checkpoint-relink', spaceId, target, newPath, supplementId }, signal),
  }
}
