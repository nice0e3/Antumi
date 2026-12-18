import { openQuestion, type QuestionedWork } from '@antumi/protocol'

// A delegation that may ask its caller: its open question is what its member waits on.
export type AskedCall = Pick<QuestionedWork, 'state' | 'attempt' | 'questions'> & { id: string; parentId: string }

// What a waiting agent's request shows above the caller's composer: its question to the caller where
// it has one open (it is stored on the delegation, not in the member's chat, so nothing is there to
// wait for), else the approvals and questions its own chat holds, and only until they arrive, a note.
export function waiterShows(pending: number, asked: Pick<QuestionedWork, 'state' | 'attempt' | 'questions'> | undefined): 'question' | 'requests' | 'loading' {
  if (asked && openQuestion(asked)) return 'question'
  return pending > 0 ? 'requests' : 'loading'
}
