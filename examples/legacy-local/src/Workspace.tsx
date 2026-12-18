import {
  ArrowRight,
  Bot,
  ChevronRight,
  Cpu,
  Mic,
  Network,
  Newspaper,
  Plus,
  ShieldCheck,
} from 'lucide-react'
import type { Dashboard } from '../server/workflow'
import './workspace.css'

export function Workspace({ data }: { data: Dashboard }) {
  const { teams, articles } = data.state
  const employees = teams.reduce((total, team) => total + team.members.length, 0)
  const review = articles.filter((a) => !a.approved && !a.needsWriting).length
  const capabilities = [
    {
      icon: Bot,
      name: 'エージェントの自律実行',
      status: '未実装',
      detail: '登録したAI社員はまだ仕事を実行しません。',
    },
    {
      icon: Cpu,
      name: 'LLM',
      status: data.draftEnabled ? '設定あり' : '未設定',
      detail: data.draftEnabled
        ? 'Azure OpenAIの設定があります。草稿作成を依頼した時だけ呼び出します。'
        : 'Azure OpenAIによる草稿作成は無効です。',
    },
    { icon: Mic, name: '音声会話', status: '未接続', detail: '音声モデルとの連携は未実装です。' },
  ]
  return (
    <div className="workspace">
      <section className="panel workspace-org">
        <div className="spread">
          <h2>組織</h2>
          <span>
            {teams.length}部門　·　AI社員 {employees}人
          </span>
        </div>
        {teams.length ? (
          <>
            <div className="workspace-teams">
              {teams.map((team) => (
                <a className="workspace-row" href={'#org/' + team.id} key={team.id}>
                  <Network size={19} />
                  <div>
                    <h3>{team.name}</h3>
                    <p>{team.goal}</p>
                  </div>
                  <small>{team.members.length}人</small>
                  <ChevronRight size={17} />
                </a>
              ))}
            </div>
            <a className="btn" href="#org">
              組織を編集
              <ArrowRight />
            </a>
          </>
        ) : (
          <div className="workspace-empty">
            <div className="workspace-symbol">
              <Network />
            </div>
            <h2>まだ部門がありません</h2>
            <p>会社名、部門の目標、AI社員の名前と職務を登録できます。</p>
            <a className="btn primary" href="#org/new">
              <Plus />
              最初の部門を作成
            </a>
          </div>
        )}
      </section>
      <section className="panel">
        <h2>AIの利用状況</h2>
        {capabilities.map(({ icon: Icon, name, status, detail }) => (
          <div className="workspace-row capability" key={name}>
            <Icon size={19} />
            <div>
              <div className="spread">
                <h3>{name}</h3>
                <span className="tag local-tag">{status}</span>
              </div>
              <p>{detail}</p>
            </div>
          </div>
        ))}
      </section>
      <section className="panel workspace-work">
        <h2>業務</h2>
        <a className="workspace-row" href="#pr">
          <Newspaper size={21} />
          <div>
            <h3>AIニュース広報</h3>
            <p>
              {articles.length
                ? '取得済み ' + articles.length + '件　·　承認待ち ' + review + '件'
                : '公式RSSの新着記事を取得し、投稿案を編集できます。'}
            </p>
          </div>
          <span className="tag ok">手動</span>
          <ChevronRight size={17} />
        </a>
        <a className="workspace-row" href="#sec">
          <ShieldCheck size={21} />
          <div>
            <h3>脅威の可視化</h3>
            <p>社内システムのログは取得していません。</p>
          </div>
          <span className="tag local-tag">未接続</span>
          <ChevronRight size={17} />
        </a>
      </section>
    </div>
  )
}
