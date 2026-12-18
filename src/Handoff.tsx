import { useId, useState, useRef } from 'react'
import { ArrowRight, Check, ChevronUp, MessagesSquare, RefreshCw, ScanText } from 'lucide-react'
import type { Handoff as Draft, MemoryView } from '../server/memoryTypes'
import type { Assignment } from '../server/schema'
import { DesignPreview } from './TeamDesign'

function Requirement({
  label,
  value,
  ordered,
}: {
  label: string
  value: string | string[]
  ordered?: boolean
}) {
  const List = ordered ? 'ol' : 'ul'
  return (
    <div className={value.length ? 'recorded' : 'unfilled'}>
      <dt>
        <span>{!!value.length && <Check />}</span>
        {label}
      </dt>
      <dd key={JSON.stringify(value)}>
        {!value.length ? (
          '未確認'
        ) : Array.isArray(value) && value.length > 1 ? (
          <List>
            {value.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </List>
        ) : (
          value
        )}
      </dd>
    </div>
  )
}

export function HandoffWarning({
  retry,
  design = false,
  disabled = false,
}: {
  retry: () => Promise<void>
  design?: boolean
  disabled?: boolean
}) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  return (
    <div role="alert" className="memory-warning handoff-warning">
      {error
        ? '再試行できませんでした。'
        : design
          ? '設計を完了できませんでした。要件だけでも下書きを作れます。'
          : '最新の会話を要件に反映できませんでした。'}
      <button
        className="link"
        disabled={pending || disabled}
        onClick={async () => {
          setPending(true)
          setError(false)
          try {
            await retry()
          } catch {
            setError(true)
          } finally {
            setPending(false)
          }
        }}
      >
        <RefreshCw />
        {design ? '設計を再試行' : '要件整理を再試行'}
      </button>
    </div>
  )
}

type Props = {
  general?: boolean
  needsPrinciples: boolean
  boardInfo: string
  draft: Draft
  threadName: string
  status: MemoryView['handoffStatus']
  design: MemoryView['design']
  retryDesign: () => Promise<void>
  job?: Assignment
  inCall: boolean
  disabled: boolean
  transfer: () => void
  retry: () => Promise<void>
}

export function Handoff({
  general,
  needsPrinciples,
  boardInfo,
  draft,
  threadName,
  status,
  job,
  inCall,
  disabled,
  transfer,
  retry,
  design,
  retryDesign,
}: Props) {
  const confirm = useRef<HTMLDialogElement>(null)
  const [review, setReview] = useState('')
  const revision = JSON.stringify([draft.through, design?.stage, design?.revision, job?.id, threadName])
  const [expanded, setExpanded] = useState(true)
  const [requirementsRevision, setRequirementsRevision] = useState<number>()
  const showDesign = design && requirementsRevision !== design.revision
  const designing = design?.stage === 'process' || design?.stage === 'team'
  const bodyId = useId()
  const open = draft.open.filter((line) => line !== draft.next)
  const hasTransfer =
    !job ||
    (!job.outcome && !!draft.outcome) ||
    (!job.sources.length && !!draft.sources.length) ||
    (!job.rules && !!(draft.rules.length || draft.process.length || draft.timing))
  const updating = status === 'updating'
  const failed = status === 'failed'
  return (
    <section className="panel handoff" aria-label="引き継ぎ要件">
      <header className="row">
        <h2>
          <ScanText />
          {design ? '業務の引き継ぎ' : '引き継ぎ要件'}
        </h2>
        <span role="status" data-state={failed ? 'failed' : (design?.stage ?? status)}>
          {updating
            ? '整理中'
            : failed
              ? '未反映'
              : design
                ? { process: '業務設計中', team: '組織設計中', ready: '提案中', failed: '設計未完了' }[
                    design.stage
                  ]
                : '下書き'}
        </span>
        <button
          className="link"
          aria-label={expanded ? '引き継ぎ要件を折りたたむ' : '引き継ぎ要件を開く'}
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronUp />
        </button>
      </header>
      {failed && <HandoffWarning retry={retry} />}
      <div id={bodyId} className="handoff-content" hidden={!expanded}>
        {design && (
          <div className="handoff-switch" role="group" aria-label="引き継ぎの表示">
            <button aria-pressed={!showDesign} onClick={() => setRequirementsRevision(design.revision)}>
              要件
            </button>
            <button aria-pressed={showDesign} onClick={() => setRequirementsRevision(undefined)}>
              設計案
            </button>
          </div>
        )}
        {design?.stage === 'failed' && !failed && (
          <HandoffWarning design retry={retryDesign} disabled={disabled || updating} />
        )}
        {showDesign ? (
          <DesignPreview design={design} draft={draft} />
        ) : (
          <div className="handoff-body">
            <h3 key={draft.brief}>{design?.process?.title ?? draft.brief}</h3>
            {draft.next && (
              <div className="handoff-question" aria-live="polite">
                <b>
                  <MessagesSquare />
                  次に確認すること
                </b>
                <p key={draft.next}>{draft.next}</p>
              </div>
            )}
            <dl>
              {design?.process?.title && <Requirement label="依頼内容" value={draft.brief} />}
              <Requirement label="成果・完了条件" value={draft.outcome} />
              <Requirement label="時期・頻度" value={draft.timing} />
              <Requirement label="情報源" value={draft.sources} />
              <Requirement label="手順" value={draft.process} ordered />
              <Requirement label="制約・承認条件" value={draft.rules} />
            </dl>
            {!!open.length && (
              <>
                <b>未確認の項目</b>
                <ul>
                  {open.map((line, index) => (
                    <li key={index}>{line}</li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
        <footer>
          {hasTransfer && (
            <button
              className="secondary"
              disabled={disabled || inCall || updating || failed || designing}
              onClick={() => {
                if (job) return transfer()
                setReview(revision)
                confirm.current?.showModal()
              }}
            >
              {job ? '未入力の要件を補う' : '業務の下書きを作る'}
              <ArrowRight />
            </button>
          )}
          <small>
            {inCall && hasTransfer
              ? '通話を終えると下書きに反映できます。'
              : job && hasTransfer
                ? '保存済みの項目は残ります。設計がそろえば審議に進みます。'
                : designing
                  ? '設計中も会話を続けられます。'
                  : design?.stage === 'ready'
                    ? '設計案も登録し、条件がそろえばAI経営ボードが審議します。'
                    : '会話だけでは委託・実行されません。'}
          </small>
          {job && hasTransfer && <small>{boardInfo}</small>}
          {job && hasTransfer && needsPrinciples && (
            <small>作戦室で「企業の原則」を登録後に審議を始めます。</small>
          )}
        </footer>
        <dialog
          className="register-dialog"
          ref={confirm}
          aria-label="業務登録の確認"
          onClose={() => setReview('')}
        >
          {review && (
            <>
              <h2>
                <ScanText />
                この内容で業務を登録しますか？
              </h2>
              <dl>
                <div>
                  <dt>{general ? '新規スレッド' : 'スレッド'}</dt>
                  <dd>{design?.process?.title ?? (general ? draft.brief : threadName)}</dd>
                </div>
                <div>
                  <dt>依頼内容</dt>
                  <dd>{draft.brief}</dd>
                </div>
                <div>
                  <dt>成果</dt>
                  <dd>{draft.outcome || '未確認'}</dd>
                </div>
                <div>
                  <dt>時期・頻度</dt>
                  <dd>{draft.timing || '未確認'}</dd>
                </div>
                <div>
                  <dt>情報源</dt>
                  <dd>{draft.sources.join('、') || '未確認'}</dd>
                </div>
                {design?.team && (
                  <div>
                    <dt>担当案</dt>
                    <dd>
                      {design.team.roles
                        .map((r) => (r.name ? r.name + '（' + r.role + '）' : r.role))
                        .join('、')}
                    </dd>
                  </div>
                )}
              </dl>
              <p>
                {general
                  ? 'この業務の専用スレッドを作成します。全体相談の会話履歴は元の場所に残り、専用スレッドにはコピーされません。'
                  : 'このスレッドに業務をひも付けます。'}
                設計がそろうとAI経営ボードが試行の可否を審議します。サンドボックスでの試行結果を5名全員が承認してからチームを配置します。
              </p>
              <p>{boardInfo}</p>
              {needsPrinciples && (
                <p className="note">
                  作戦室で「企業の原則」を登録するまで審議を待機します。登録後、自動で審議を始めます。
                </p>
              )}
              {review !== revision && (
                <p role="alert">要件が更新されました。いったん戻って内容をご確認ください。</p>
              )}
              <div className="actions">
                <button className="link" onClick={() => confirm.current?.close()}>
                  会話に戻る
                </button>
                <button
                  className="primary"
                  disabled={disabled || inCall || updating || failed || designing || review !== revision}
                  onClick={() => {
                    confirm.current?.close()
                    transfer()
                  }}
                >
                  この業務を登録
                  <ArrowRight />
                </button>
              </div>
            </>
          )}
        </dialog>
      </div>
    </section>
  )
}
