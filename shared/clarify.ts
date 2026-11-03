import type { ClarifyQuestion } from '../third_party/hermes/gateway-contract.generated.ts'

export type Question = Omit<ClarifyQuestion, 'choices'> & { choices?: string[] }

function isQuestion(entry: unknown): entry is Question {
  const question = entry as Question | null
  return !!question && typeof question.qid === 'string' && typeof question.question === 'string'
}

/** Questions the user still has to answer: replayed requests carry their locked answers. */
export function unansweredQuestions(raw: unknown, answers: unknown): Question[] {
  if (!Array.isArray(raw)) return []
  const locked = answers && typeof answers === 'object' ? new Set(Object.keys(answers)) : new Set<string>()
  return raw
    .filter(isQuestion)
    .filter(question => !locked.has(question.qid))
    .map(question => ({
      ...question,
      choices: Array.isArray(question.choices) ? question.choices : undefined,
      multi_select: question.multi_select === true
    }))
}

/**
 * Progress after answering one question. The answered id always goes; `remaining` only prunes
 * the others when the backend sends it. A batch ends on `expired` or an explicit empty list.
 */
export function afterAnswer(
  questions: unknown,
  qid: string,
  remaining: string[] | null | undefined,
  expired: boolean
): { questions: Question[], done: boolean } {
  const list = unansweredQuestions(questions, null)
  const kept = list.filter(question => question.qid !== qid && (!remaining || remaining.includes(question.qid)))
  const done = expired || (Array.isArray(remaining) && remaining.length === 0)
  return { questions: kept, done: done || kept.length === 0 }
}
