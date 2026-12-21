import { useState } from 'react'
import { CalendarClock, ChevronRight, Pause, Pencil, Play, Plus } from 'lucide-react'
import { type Assignment, type SchedulePlan, routes } from '../server/schema'
import { nextOccurrence } from '../server/schedule'
import { revisionNotice } from './QualityHistory'
import { boardApproved } from './overview'
import {
  frequencies,
  pendingInterruption,
  scheduleAlert,
  scheduleLabel,
  scheduleStates,
  scheduleTime,
  weekdays,
  type Schedule,
} from './scheduleInfo'
import type { Props } from './Studio'
import './WorkSchedule.css'

const zones = Intl.supportedValuesOf('timeZone')
function budgetLabel(plan: SchedulePlan) {
  return plan.budgetYen ? '1回の予算 ' + plan.budgetYen.toLocaleString('ja-JP') + '円' : '予算の設定なし'
}

function Timing({ schedule }: { schedule: Schedule }) {
  const { nextAt, timeZone, lastAt, status, enabled } = schedule
  return (
    <div className="routine-schedule">
      {lastAt && lastAt !== nextAt && (
        <span>
          前回 <time dateTime={lastAt}>{scheduleTime(lastAt, timeZone)}</time>
        </span>
      )}
      {(enabled || (lastAt === nextAt && status === 'held')) && (
        <span>
          {status === 'waiting' || status === 'running' || status === 'recovering' || status === 'held'
            ? '対象の予定'
            : '次回'}{' '}
          <time dateTime={nextAt}>{scheduleTime(nextAt, timeZone)}</time>
        </span>
      )}
    </div>
  )
}

export function ScheduleSummary({
  job,
  href,
  compact,
}: {
  job: Assignment
  href: string
  compact?: boolean
}) {
  const { schedule } = job
  if (job.supersededBy || (!schedule && (compact || !boardApproved(job)))) return null
  const issue = scheduleAlert(schedule)
  return (
    <section
      className={compact ? 'routine-summary' : 'surface routine-card'}
      data-status={issue ? 'error' : undefined}
    >
      <div className="routine-line">
        <span className="routine-badge">
          <CalendarClock />
          {schedule ? scheduleLabel(schedule) : '繰り返し実行'}
        </span>
        {schedule && <span className="routine-status">{issue ?? scheduleStates[schedule.status]}</span>}
        {schedule && <Timing schedule={schedule} />}
        <a href={href + '/run'}>
          {schedule ? '予定を確認' : '予定を設定'}
          <ChevronRight />
        </a>
      </div>
      {schedule?.reason && <small>{schedule.reason}</small>}
    </section>
  )
}

type Controls = Pick<Props, 'busy' | 'send'> & {
  job: Assignment
  model: string
  audio: boolean
  blocked: boolean
}

export function InterruptionNotice({ job, busy, send }: Pick<Controls, 'job' | 'busy' | 'send'>) {
  const item = pendingInterruption(job)
  if (!item) return null
  const zone = job.schedule?.timeZone ?? 'Asia/Tokyo'
  const { scheduledFor, stage, reference, completedSteps, inputDigest } = item
  return (
    <section className="surface stack schedule-panel" aria-label="中断した処理の照合">
      <h3>外部処理の結果を照合してください</h3>
      <div>
        <b>
          <time dateTime={scheduledFor}>{scheduleTime(scheduledFor, zone)}</time>（{zone}）
        </b>
        <p>
          中断した処理　{stage}　·　確定した工程　{completedSteps}件
        </p>
        <small>
          実行ID　<code>{reference}</code>
        </small>
        {inputDigest && (
          <small>
            入力の版　<code>{inputDigest}</code>
          </small>
        )}
      </div>
      <p className="note">
        外部サービス側の処理結果を確認するまで、手動実行と予定の開始・再開を停止しています。中断した回を自動で再送することはありません。
      </p>
      {!job.supersededBy && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() =>
            send(
              { action: 'schedule', mode: 'acknowledge', target: job.id, reference },
              '実行ID　' +
                reference +
                '\n中断した「' +
                stage +
                '」の結果を外部サービスで照合しましたか？\n確認済みとして記録します。中断した回は再送しません。次回以降の予定は別途再開してください。',
            )
          }
        >
          照合済みとして記録
        </button>
      )}
    </section>
  )
}

function disclosure(job: Assignment, plan: SchedulePlan, model: string, audio: boolean) {
  const sources = job.sources.map((s) => s.name + '（' + routes[s.route] + '）').join('、')
  const waits = audio || job.sources.some((source) => source.route === 'manual')
  return [
    scheduleLabel(plan) + '　' + budgetLabel(plan),
    '次回予定　' + scheduleTime(nextOccurrence(plan, Date.now()), plan.timeZone),
    sources && '情報源　' + sources,
    waits
      ? '資料や音声が必要な回は入力を待ちます。以前の入力は使いません。'
      : '予定のたびに情報源を読み取り、画面を閉じていても業務を実行します。',
    '業務の要件・資料・工程の成果を ' +
      model +
      ' に送信します。品質確認に合格した成果をこの業務に保存します。直近の入力と成果は改善の試行や審議で再利用します。',
    '毎回モデルの利用料が発生します。' + revisionNotice,
    plan.budgetYen && '費用は応答後に判定するため、予算を超える場合があります。',
    'この内容で繰り返し実行を許可しますか？',
  ]
    .filter(Boolean)
    .join('\n')
}

function Editor({ job, busy, send, model, audio, blocked, close }: Controls & { close: () => void }) {
  const current = job.schedule
  const [frequency, setFrequency] = useState<SchedulePlan['frequency']>(current?.frequency ?? 'daily')
  const [weekday, setWeekday] = useState(current?.weekday ?? 1)
  const [time, setTime] = useState(current?.time ?? '09:00')
  const [timeZone, setTimeZone] = useState(current?.timeZone ?? 'Asia/Tokyo')
  const [budget, setBudget] = useState(current?.budgetYen?.toString() ?? '')
  const validBudget = budget === '' || (Number.isSafeInteger(Number(budget)) && Number(budget) > 0)
  const plan: SchedulePlan = {
    frequency,
    time,
    timeZone,
    ...(frequency === 'weekly' && { weekday }),
    ...(budget && { budgetYen: Number(budget) }),
  }
  const at =
    /^([01]\d|2[0-3]):[0-5]\d$/.test(time) && validBudget ? nextOccurrence(plan, Date.now()) : undefined
  return (
    <form
      className="stack"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!at || busy || blocked) return
        if (
          await send(
            { action: 'schedule', target: job.id, mode: 'save', plan },
            disclosure(job, plan, model, audio),
          )
        )
          close()
      }}
    >
      <fieldset className="schedule-fields" disabled={busy}>
        <label>
          繰り返し
          <select
            value={frequency}
            onChange={(e) => setFrequency(e.target.value as SchedulePlan['frequency'])}
          >
            {Object.entries(frequencies).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {frequency === 'weekly' && (
          <label>
            曜日
            <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
              {weekdays.map((name, day) => (
                <option key={day} value={day}>
                  {name}曜日
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          開始時刻
          <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
        <label>
          タイムゾーン
          <select value={timeZone} onChange={(e) => setTimeZone(e.target.value)}>
            {[...new Set(['Asia/Tokyo', 'UTC', timeZone, ...zones])].map((zone) => (
              <option key={zone}>{zone}</option>
            ))}
          </select>
        </label>
        <label>
          1回の予算（円・任意）
          <input
            type="number"
            min="1"
            step="1"
            value={budget}
            placeholder="設定なし"
            onChange={(e) => setBudget(e.target.value)}
          />
        </label>
      </fieldset>
      <div>
        {!validBudget && <small role="alert">予算は1円以上の整数で入力してください。</small>}
        {at && (
          <p role="status">
            次回予定　<time dateTime={at}>{scheduleTime(at, timeZone)}</time>（{timeZone}）
          </p>
        )}
        <small>
          予算を設定すると、各応答後に概算額が予算に達した場合や計算できない場合に以降の工程を保留します。実際の請求額は予算を超えることがあります。
        </small>
      </div>
      <div className="schedule-disclosure">
        <b>毎回利用する情報源</b>
        {job.sources.map((source, i) => (
          <p key={i}>
            {source.name}（{routes[source.route]}）{source.scope && '　' + source.scope}
          </p>
        ))}
        {(audio || job.sources.some((s) => s.route === 'manual')) && (
          <small>
            手渡し資料や音声が必要な回は入力を待ちます。下の実行欄から新しい資料を渡してください。
          </small>
        )}
        <b>送信先と成果物</b>
        <p>{model} で処理し、品質確認に合格した成果をこの業務に保存します。</p>
      </div>
      <div className="actions">
        <button className="link" type="button" disabled={busy} onClick={close}>
          キャンセル
        </button>
        <button className="primary" type="submit" disabled={busy || blocked || !at}>
          予定を確認して開始
        </button>
      </div>
    </form>
  )
}

export function SchedulePanel(props: Controls) {
  const { job, busy, send, model, audio } = props
  const blocked = props.blocked || !!pendingInterruption(job)
  const [editing, edit] = useState(false)
  const { schedule, id: target } = job
  const enabled = schedule?.enabled
  const waiting = schedule?.status === 'waiting'
  return (
    <section className="surface stack schedule-panel" aria-label="繰り返し実行">
      <header className="row wrap">
        <h3>
          <CalendarClock aria-hidden />
          繰り返し実行
        </h3>
        {schedule && (
          <span className="chip">{scheduleAlert(schedule) ?? scheduleStates[schedule.status]}</span>
        )}
        {!schedule && !editing && (
          <button className="secondary" disabled={busy || blocked} onClick={() => edit(true)}>
            <Plus />
            予定を設定
          </button>
        )}
      </header>
      {schedule && (
        <div>
          <b>
            {scheduleLabel(schedule)}　{budgetLabel(schedule)}
          </b>
          <Timing schedule={schedule} />
          {schedule.reason && (
            <p role="status" className="note">
              {schedule.reason}
            </p>
          )}
          {waiting && <small>下の実行欄から今回の資料を渡して実行してください。</small>}
          {schedule.status === 'held' && (
            <small>再開すると、保留した回を再送せずに次の予定から実行します。</small>
          )}
          {schedule.completedSteps !== undefined && (
            <small>確定した工程　{schedule.completedSteps}件</small>
          )}
          {schedule.lastRun && (
            <small>
              実行ID　<code>{schedule.lastRun}</code>
            </small>
          )}
        </div>
      )}
      {props.blocked && (
        <small>予定を設定・再開するには、初期設定、業務の承認、接続状態を確認してください。</small>
      )}
      {editing ? (
        <Editor {...props} blocked={blocked} close={() => edit(false)} />
      ) : (
        schedule && (
          <div className="actions">
            <button
              type="button"
              className="link"
              disabled={busy}
              onClick={() =>
                send(
                  { action: 'schedule', target, mode: 'cancel' },
                  'この予定を取り消しますか？ 保存済みの成果は残ります。',
                )
              }
            >
              予定を取り消す
            </button>
            <button type="button" className="link" disabled={busy || blocked} onClick={() => edit(true)}>
              <Pencil />
              予定を変更
            </button>
            {enabled ? (
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => send({ action: 'schedule', target, mode: 'pause' })}
              >
                <Pause />
                一時停止
              </button>
            ) : (
              <button
                type="button"
                className="secondary"
                disabled={busy || blocked}
                onClick={() =>
                  send(
                    { action: 'schedule', target, mode: 'resume' },
                    disclosure(job, schedule, model, audio),
                  )
                }
              >
                <Play />
                次回から再開
              </button>
            )}
          </div>
        )
      )}
    </section>
  )
}
