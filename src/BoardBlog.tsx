import { useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpenText,
  ChevronRight,
  Feather,
  ShieldCheck,
} from 'lucide-react'
import { boardNames, type BoardRole } from '../server/headquarters'
import type { Assignment, BlogPost, Dashboard } from '../server/schema'
import { threadIdFor } from '../server/threads'
import { emblems, mandates } from './Board'
import { boardApproved } from './overview'
import { nextStep, tabs } from './journey'
import { threadHref } from './threadList'
import './BoardBlog.css'

const authors = Object.keys(boardNames) as BoardRole[]
const date = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'long', timeZone: 'Asia/Tokyo' })
const path = (post: BlogPost) => '#blog/' + encodeURIComponent(post.id)
const pageSize = 10

// The five symbols are the same as on the board. On an article cover the
// writer's seat is highlighted, while the byline uses the name at publication.
function CoverArt({ role }: { role?: BoardRole }) {
  return (
    <svg className="blog-art" viewBox="-140 -130 280 260" fill="none" aria-hidden>
      <g stroke="currentColor" opacity=".36">
        <circle r="130" strokeDasharray="1 7.17" strokeWidth="4" />
        <circle r="116" />
        <circle r="93" strokeDasharray="3 4" />
        <circle r="53" />
        {authors.map((seat, i) => (
          <path key={seat} transform={'rotate(' + i * 72 + ')'} d="M0 0V-93L88.45 -28.74" />
        ))}
      </g>
      <circle r="42" fill="#102d50" stroke="currentColor" />
      <Feather x="-17" y="-17" className="blog-pen" />
      {authors.map((seat, i) => {
        const Icon = emblems[seat]
        const angle = i * 72
        return (
          <g
            key={seat}
            data-writer={role === seat}
            transform={'rotate(' + angle + ') translate(0 -93) rotate(' + -angle + ')'}
          >
            <circle r="19" />
            <Icon x="-9" y="-9" />
          </g>
        )
      })}
    </svg>
  )
}

function Byline({ post }: { post: BlogPost }) {
  const Icon = emblems[post.role]
  return (
    <div className="blog-byline">
      <Icon aria-hidden />
      <b>{post.name}</b>
      <span title={mandates[post.role]}>{post.role}</span>
      <time dateTime={post.publishedAt}>{date.format(new Date(post.publishedAt))}</time>
    </div>
  )
}

function PublicationStatus({ data, job }: { data: Dashboard; job: Assignment }) {
  const step = nextStep(job, data)
  const schedule = data.presets?.find((task) => task.id === 'blog')
  const setup = !data.state.narrative
  const message =
    boardApproved(job) && schedule?.status === 'waiting'
      ? schedule.summary
      : step.tab === 'run' && schedule?.status === 'error'
        ? '前回は掲載に至りませんでした。業務の実行結果をご確認ください。'
        : step.label
  return (
    <div className="blog-status">
      <span>{message}</span>
      <a
        className="secondary"
        href={setup ? '#principles' : threadHref(threadIdFor(data.state, job)) + '/manage'}
      >
        {setup ? '企業の原則を登録' : tabs[step.tab] + 'を開く'}
        <ChevronRight aria-hidden />
      </a>
    </div>
  )
}

function Start({ data, job }: { data: Dashboard; job?: Assignment }) {
  return (
    <>
      <section className="blog-cover">
        <CoverArt />
        <div>
          <small>
            <BookOpenText aria-hidden />
            掲載記事 0件
          </small>
          <h2>経営ボードの5つの視点</h2>
          <p>
            どんな理由で業務を変えたのか。何を守るために、あえて変えなかったのか。経営ボードの5人が日替わりで綴ります。
          </p>
          <p>AIシオリの事実照合とAIリツの独立レビューを経て、VIVANT内に掲載します。</p>
        </div>
        {job && <PublicationStatus data={data} job={job} />}
      </section>
      <section className="blog-contributors">
        <div className="row">
          <h2>執筆者</h2>
          <a href="#home/board">
            役員の担当範囲を見る
            <ChevronRight aria-hidden />
          </a>
        </div>
        <div className="blog-writers">
          {authors.map((role) => {
            const Icon = emblems[role]
            return (
              <div key={role}>
                <span>
                  <Icon aria-hidden />
                  {role}
                </span>
                <b>{boardNames[role]}</b>
                <small>{mandates[role]}</small>
              </div>
            )
          })}
        </div>
      </section>
    </>
  )
}

function Article({ post, posts }: { post: BlogPost; posts: BlogPost[] }) {
  const index = posts.indexOf(post)
  const previous = posts[index + 1]
  const next = posts[index - 1]
  return (
    <article className="blog-article">
      <a className="backlink" href="#blog">
        <ArrowLeft aria-hidden />
        経営ブログに戻る
      </a>
      <header>
        <Byline post={post} />
        <h1>{post.title}</h1>
      </header>
      <p>{post.body}</p>
      <footer>
        <small>
          <ShieldCheck aria-hidden />
          AIシオリの事実照合・AIリツの独立レビュー済み
        </small>
        <a href={'#job/' + post.jobId}>
          掲載業務を見る
          <ArrowUpRight aria-hidden />
        </a>
      </footer>
      <nav aria-label="前後の記事">
        {previous && (
          <a rel="prev" href={path(previous)}>
            <ArrowLeft aria-hidden />
            前の記事
          </a>
        )}
        {next && (
          <a rel="next" href={path(next)}>
            次の記事
            <ArrowRight aria-hidden />
          </a>
        )}
      </nav>
    </article>
  )
}

export function BoardBlog({ data, id }: { data: Dashboard; id?: string }) {
  const [writer, setWriter] = useState<BoardRole>()
  const [limit, setLimit] = useState(pageSize)
  const posts = data.blog ?? []
  const job = data.state.assignments.find((j) => j.presetId === 'blog')
  const filtered = writer ? posts.filter((p) => p.role === writer) : posts
  if (id) {
    const post = posts.find((p) => encodeURIComponent(p.id) === id)
    return post ? (
      <Article post={post} posts={writer === post.role ? filtered : posts} />
    ) : (
      <section className="surface blank">
        <h1>この記事は見つかりません</h1>
        <a href="#blog">経営ブログに戻る</a>
      </section>
    )
  }
  const [latest, ...archive] = filtered
  return (
    <div className="board-blog">
      <div className="row title wrap">
        <h1>経営ブログ</h1>
        {job && (
          <a href={'#job/' + job.id}>
            掲載業務を見る
            <ArrowUpRight aria-hidden />
          </a>
        )}
      </div>
      {!posts.length ? (
        <Start data={data} job={job} />
      ) : (
        <>
          <div className="blog-filter" role="group" aria-label="執筆者で絞り込み">
            {[undefined, ...authors].map((role) => (
              <button
                key={role ?? 'all'}
                aria-pressed={writer === role}
                onClick={() => {
                  setWriter(role)
                  setLimit(pageSize)
                }}
              >
                {role ? boardNames[role] : 'すべて'}
              </button>
            ))}
          </div>
          {latest ? (
            <a className="blog-cover" href={path(latest)} aria-label={latest.title}>
              <CoverArt role={latest.role} />
              <div>
                <small>
                  <Feather aria-hidden />
                  最新記事
                </small>
                <h2>{latest.title}</h2>
                <Byline post={latest} />
                <p>{latest.body}</p>
                <span>
                  記事を読む
                  <ArrowRight aria-hidden />
                </span>
              </div>
            </a>
          ) : (
            <p className="surface" role="status">
              {writer && boardNames[writer]}の記事はまだありません。
            </p>
          )}
          {archive.length > 0 && (
            <section className="blog-archive">
              <h2>過去の記事</h2>
              {archive.slice(0, limit).map((post) => (
                <a href={path(post)} key={post.id}>
                  <div>
                    <Byline post={post} />
                    <h3>{post.title}</h3>
                  </div>
                  <ChevronRight aria-hidden />
                </a>
              ))}
              {archive.length > limit && (
                <button className="secondary" onClick={() => setLimit(limit + pageSize)}>
                  さらに表示
                </button>
              )}
            </section>
          )}
        </>
      )}
    </div>
  )
}
